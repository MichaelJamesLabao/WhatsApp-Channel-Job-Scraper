// ==UserScript==
// @name         WhatsApp Channel Job Scraper to Google Sheets
// @namespace    http://tampermonkey.net/
// @version      1.4
// @description  Expands "Read more", filters jobs matching your profile/eligibility from the last 7 days, and saves to Google Sheets.
// @match        https://web.whatsapp.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      script.google.com
// @connect      script.googleusercontent.com
// ==/UserScript==

(function () {
  'use strict';

  // ================= CONFIGURATION =================
  const WEB_APP_URL = 'https://script.google.com/macros/s/YOUR_SCRIPT_ID/exec';
  const SECRET_TOKEN = 'YOUR_SECRET_TOKEN'; // Must match Script Properties -> SECRET_TOKEN
  const DAYS_TO_KEEP = 7;
  const SEND_DELAY_MS = 1200;

  // Profile Eligibility Settings
  const MAX_YEARS_ALLOWED = 3; // Skip jobs demanding 4+ years of experience

  const INCLUDE_KEYWORDS = [
    // Database & Data
    'database', 'sql', 'mysql', 'rdbms', 'data analyst', 'data engineer',
    'data entry', 'data management', 'data specialist', 'etl', 'bi analyst',
    // Software / Backend
    'backend', 'back-end', 'python', 'flask', 'software developer',
    'software engineer', 'web developer', 'full stack', 'fullstack', 'programmer',
    // IT Support & Operations
    'it support', 'technical support', 'tech support', 'helpdesk', 'help desk',
    'service desk', 'desktop support', 'it technician', 'it officer',
    'it executive', 'it administrator', 'system admin', 'systems administrator',
    'network support', 'application support', 'it coordinator'
  ];

  const EXCLUDE_TITLE_KEYWORDS = [
    'senior', 'sr.', 'sr ', 'lead', 'manager', 'director', 'head of',
    'vp ', 'vice president', 'principal', 'architect', 'supervisor',
    'driver', 'nurse', 'doctor', 'pharmacist', 'teacher', 'lecturer',
    'chef', 'cook', 'waiter', 'barista', 'cleaner', 'housekeeping',
    'security guard', 'mechanic', 'welder', 'electrician', 'plumber',
    'carpenter', 'mason', 'machine operator', 'civil engineer',
    'mechanical engineer', 'electrical engineer', 'quantity surveyor',
    'accountant', 'auditor', 'legal', 'lawyer', 'hr manager', 'sales executive'
  ];
  // =================================================

  let isScraping = false;
  let filterMyJobsOnly = true;
  let sendQueue = [];
  let isProcessingQueue = false;

  const seenHashes = new Set(GM_getValue('seen_job_hashes', []));

  function saveSeenHashes() {
    const arr = Array.from(seenHashes).slice(-2000);
    GM_setValue('seen_job_hashes', arr);
  }

  function hashText(str) {
    let hash = 5381;
    for (let i = 0; i < str.length; i++) {
      hash = ((hash << 5) + hash) + str.charCodeAt(i);
    }
    return 'msg_' + (hash >>> 0).toString(16);
  }

  function parseWhatsAppDateLabel(label) {
    if (!label) return null;
    const clean = label.trim().toUpperCase();
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    if (clean === 'TODAY') return todayStart;
    if (clean === 'YESTERDAY') {
      const d = new Date(todayStart);
      d.setDate(d.getDate() - 1);
      return d;
    }

    const weekdays = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
    const dayIdx = weekdays.indexOf(clean);
    if (dayIdx !== -1) {
      const diff = (now.getDay() - dayIdx + 7) % 7 || 7;
      const d = new Date(todayStart);
      d.setDate(d.getDate() - diff);
      return d;
    }

    const slashMatch = clean.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
    if (slashMatch) {
      let part1 = parseInt(slashMatch[1], 10);
      let part2 = parseInt(slashMatch[2], 10);
      let year = parseInt(slashMatch[3], 10);
      if (year < 100) year += 2000;

      let day = part1;
      let month = part2 - 1;
      if (part2 > 12) {
        month = part1 - 1;
        day = part2;
      }
      const d = new Date(year, month, day);
      if (!isNaN(d.getTime())) return d;
    }

    const native = new Date(label);
    if (!isNaN(native.getTime())) return native;
    return null;
  }

  function resolveMessageDate(node, currentSectionDate) {
    const copyable = node.querySelector('[data-pre-plain-text]');
    if (copyable) {
      const meta = copyable.getAttribute('data-pre-plain-text') || '';
      const dateMatch = meta.match(/\[([^\]]+)\]/);
      if (dateMatch) {
        const parsed = new Date(dateMatch[1]);
        if (!isNaN(parsed.getTime())) return parsed;
      }
    }
    return currentSectionDate || new Date();
  }

  function isWithinLastNDays(dateObj, days) {
    if (!dateObj || isNaN(dateObj.getTime())) return true;
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    return dateObj >= cutoff;
  }

  function expandReadMore(node) {
    const candidates = node.querySelectorAll('span[role="button"], div[role="button"], button');
    for (const btn of candidates) {
      const label = (btn.innerText || btn.textContent || '').trim();
      if (/^read more$/i.test(label)) {
        btn.click();
        return true;
      }
    }
    return false;
  }

  function parseJobPost(text) {
    const cleanText = text.replace(/\u200e|\u200f/g, '').trim();
    const lines = cleanText.split('\n').map(l => l.trim()).filter(Boolean);

    // 1. Extract Contact
    const emailMatch = cleanText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    const phoneMatch = cleanText.match(/(?:\+971|00971|05)\s*[\d\s\-()]{7,13}/);
    const contact = emailMatch
      ? emailMatch[0].toLowerCase()
      : (phoneMatch ? phoneMatch[0].replace(/\s+/g, ' ').trim() : '');

    // 2. Extract Position
    let position = '';
    const pipeHeaderRegex = /(?:WE ARE HIRING|HIRING|VACANCY|JOB OPENING)\s*\|\s*([^\n\r]+)/i;
    const posColonRegex = /(?:Position|Role|Job Title|Vacancy|Hiring(?:\s+for)?)\s*[:\-–]\s*([^\n\r]+)/i;
    const hiringPhraseRegex = /(?:We are hiring|Hiring for|Urgent requirement for|Looking for)\s+(?:an?\s+)?([^\n\r.]+)/i;

    if (pipeHeaderRegex.test(cleanText)) {
      position = cleanText.match(pipeHeaderRegex)[1].trim();
    } else if (posColonRegex.test(cleanText)) {
      position = cleanText.match(posColonRegex)[1].replace(/^Hiring\s*:\s*/i, '').trim();
    } else if (hiringPhraseRegex.test(cleanText)) {
      position = cleanText.match(hiringPhraseRegex)[1].trim();
    } else if (lines.length > 0) {
      const firstLine = lines[0].replace(/^[^\w\s]+\s*/, '').trim();
      if (firstLine.length > 3 && firstLine.length <= 85) {
        position = firstLine;
      }
    }

    // 3. Extract Location
    let location = '';
    const locRegex = /(?:Location|City|Emirate|Place|Work Location)\s*[:\-–]\s*([^\n\r]+)/i;
    if (locRegex.test(cleanText)) {
      location = cleanText.match(locRegex)[1].trim();
    } else {
      const uaeMatch = cleanText.match(/\b(Dubai|Abu Dhabi|Sharjah|Ajman|Ras Al Khaimah|Fujairah|Umm Al Quwain|UAE)\b/i);
      if (uaeMatch) location = uaeMatch[0];
    }

    // 4. Extract Experience
    let experience = '';
    const expRegex = /(?:Experience|Exp|Work Experience)\s*[:\-–]\s*([^\n\r]+)/i;
    const yearsRegex = /(\d+\s*(?:-|–|to)\s*\d+\s*years?|\d+\+?\s*years?\s*(?:of\s*)?experience|minimum\s+\w+\s+years?\s+of\s+[\w\s]+experience)/i;

    if (expRegex.test(cleanText)) {
      experience = cleanText.match(expRegex)[1].trim();
    } else if (yearsRegex.test(cleanText)) {
      experience = cleanText.match(yearsRegex)[1].trim();
    }

    return { position, location, experience, contact, rawText: cleanText };
  }

  /**
   * Evaluates whether a parsed job post matches your target roles & eligibility.
   * Returns { eligible: boolean, reason: string }
   */
  function isEligibleJob(parsed) {
    const titleLower = (parsed.position || '').toLowerCase();
    const fullLower = (parsed.rawText || '').toLowerCase();

    // 1. Check gender restriction (skip "Female only" / "Gender: Female")
    if (/\bgender\s*[:\-–]\s*female\b/i.test(fullLower) || /\bfemale\s+(?:only|candidates?\s+only|preferred)\b/i.test(fullLower)) {
      return { eligible: false, reason: 'Female-only restriction' };
    }

    // 2. Check excluded senior / unrelated titles
    for (const badWord of EXCLUDE_TITLE_KEYWORDS) {
      if (titleLower.includes(badWord)) {
        return { eligible: false, reason: `Excluded title keyword: ${badWord}` };
      }
    }

    // 3. Check experience requirement (extract minimum required years)
    const expSource = `${parsed.experience} ${parsed.rawText}`;
    const yearMatches = [...expSource.matchAll(/(\d+)\s*(?:(?:-|–|to)\s*(\d+))?\s*\+?\s*years?/gi)];
    for (const match of yearMatches) {
      const minYears = parseInt(match[1], 10);
      // Ignore unrelated numbers like "10 years old company" by checking context or realistic range (1-20)
      if (minYears > MAX_YEARS_ALLOWED && minYears <= 20) {
        return { eligible: false, reason: `Requires ${minYears}+ years (max ${MAX_YEARS_ALLOWED})` };
      }
    }

    // 4. Must match at least one target IT / Database / Support / Data keyword
    const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const matchedKeyword = INCLUDE_KEYWORDS.find((kw) => {
      const rx = new RegExp(`\\b${escapeRegex(kw)}\\b`, 'i');
      return rx.test(titleLower) || rx.test(fullLower);
    });

    if (!matchedKeyword) {
      return { eligible: false, reason: 'No matching IT/Database/Support/Data keyword' };
    }

    return { eligible: true, reason: `Matched: ${matchedKeyword}` };
  }

  function processQueue() {
    if (isProcessingQueue || sendQueue.length === 0) return;
    isProcessingQueue = true;

    const item = sendQueue.shift();
    updateBadge(`Sending (${sendQueue.length} left)...`);

    GM_xmlhttpRequest({
      method: 'POST',
      url: WEB_APP_URL,
      headers: { 'Content-Type': 'application/json' },
      data: JSON.stringify({
        token: SECRET_TOKEN,
        ...item
      }),
      onload: function (res) {
        console.log('[JobScraper] Saved:', item.position || item.contact, res.responseText);
        setTimeout(() => {
          isProcessingQueue = false;
          if (sendQueue.length === 0) {
            updateBadge(isScraping ? 'Scraper: ON (7d)' : 'Scraper: OFF');
          } else {
            processQueue();
          }
        }, SEND_DELAY_MS);
      },
      onerror: function (err) {
        console.error('[JobScraper] Failed:', err);
        isProcessingQueue = false;
        updateBadge('Error (Check Console)');
      }
    });
  }

  let rescanTimer = null;

  function scanMessages() {
    if (!isScraping) return;

    const mainPane = document.querySelector('#main');
    if (!mainPane) return;

    const rows = mainPane.querySelectorAll('div[role="row"], div[data-id]');
    let currentSectionDate = null;
    let expandedAny = false;

    rows.forEach((node) => {
      const textEl = node.querySelector('.selectable-text');

      // 1. Track date divider pills
      if (!textEl) {
        const bannerText = (node.innerText || '').trim();
        if (bannerText.length > 0 && bannerText.length <= 25) {
          const parsedBannerDate = parseWhatsAppDateLabel(bannerText);
          if (parsedBannerDate) {
            currentSectionDate = parsedBannerDate;
          }
        }
        return;
      }

      // 2. Skip messages older than 7 days
      const msgDate = resolveMessageDate(node, currentSectionDate);
      if (!isWithinLastNDays(msgDate, DAYS_TO_KEEP)) {
        return;
      }

      // 3. Expand "Read more" and wait before reading
      if (expandReadMore(node)) {
        expandedAny = true;
        return;
      }

      const rawText = textEl.innerText.trim();
      if (rawText.length < 40) return;

      const looksLikeJob = /@|\+971|05\d|hiring|vacancy|position|experience|location|cv|resume/i.test(rawText);
      if (!looksLikeJob) return;

      const hash = hashText(rawText);
      if (seenHashes.has(hash)) return;

      const parsed = parseJobPost(rawText);

      // 4. Apply Profile Eligibility Filter if enabled
      if (filterMyJobsOnly) {
        const check = isEligibleJob(parsed);
        if (!check.eligible) {
          console.log(`[JobScraper] Skipped (${check.reason}):`, parsed.position || rawText.slice(0, 50));
          seenHashes.add(hash); // Mark seen so we don't re-evaluate it every DOM mutation
          saveSeenHashes();
          return;
        }
        console.log(`[JobScraper] Eligible (${check.reason}):`, parsed.position);
      }

      seenHashes.add(hash);
      saveSeenHashes();

      sendQueue.push({
        ...parsed,
        postDate: msgDate.toISOString(),
        hash
      });
      processQueue();
    });

    if (expandedAny) {
      clearTimeout(rescanTimer);
      rescanTimer = setTimeout(scanMessages, 450);
    }
  }

  let toggleBtn;
  let filterBtn;

  function updateBadge(text) {
    if (toggleBtn) toggleBtn.textContent = text;
  }

  function injectUI() {
    if (document.getElementById('wa-job-scraper-wrap')) return;

    const wrap = document.createElement('div');
    wrap.id = 'wa-job-scraper-wrap';
    Object.assign(wrap.style, {
      position: 'fixed',
      bottom: '20px',
      right: '20px',
      zIndex: '99999',
      display: 'flex',
      gap: '8px'
    });

    filterBtn = document.createElement('button');
    filterBtn.id = 'wa-job-filter-btn';
    filterBtn.textContent = 'Filter: My Roles';
    Object.assign(filterBtn.style, {
      padding: '10px 14px',
      backgroundColor: '#0f766e',
      color: '#ffffff',
      border: '2px solid #14b8a6',
      borderRadius: '24px',
      fontSize: '12px',
      fontWeight: '600',
      cursor: 'pointer',
      boxShadow: '0 4px 12px rgba(0,0,0,0.3)'
    });

    filterBtn.addEventListener('click', () => {
      filterMyJobsOnly = !filterMyJobsOnly;
      filterBtn.textContent = filterMyJobsOnly ? 'Filter: My Roles' : 'Filter: All Jobs';
      filterBtn.style.backgroundColor = filterMyJobsOnly ? '#0f766e' : '#374151';
      if (isScraping) scanMessages();
    });

    toggleBtn = document.createElement('button');
    toggleBtn.id = 'wa-job-scraper-btn';
    toggleBtn.textContent = 'Scraper: OFF';
    Object.assign(toggleBtn.style, {
      padding: '10px 16px',
      backgroundColor: '#1f2937',
      color: '#ffffff',
      border: '2px solid #25D366',
      borderRadius: '24px',
      fontSize: '13px',
      fontWeight: '600',
      cursor: 'pointer',
      boxShadow: '0 4px 12px rgba(0,0,0,0.3)'
    });

    toggleBtn.addEventListener('click', () => {
      isScraping = !isScraping;
      toggleBtn.style.backgroundColor = isScraping ? '#128C7E' : '#1f2937';
      updateBadge(isScraping ? 'Scraper: ON (7d)' : 'Scraper: OFF');
      if (isScraping) scanMessages();
    });

    wrap.appendChild(filterBtn);
    wrap.appendChild(toggleBtn);
    document.body.appendChild(wrap);
  }

  const observer = new MutationObserver(() => {
    injectUI();
    if (isScraping) scanMessages();
  });

  observer.observe(document.body, { childList: true, subtree: true });
})();
