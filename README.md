# WhatsApp Channel Job Scraper to Google Sheets

A lightweight Tampermonkey userscript and Google Apps Script webhook pipeline that automatically extracts, filters, and logs job vacancies from WhatsApp Web Channels directly into a structured Google Sheet.

## Overview

Public WhatsApp Channels lack a native API or export mechanism for job listings. This project solves that by observing the WhatsApp Web DOM in real time, expanding truncated posts, parsing unstructured vacancy announcements into clean fields, filtering out irrelevant or senior-only roles, and pushing eligible opportunities to Google Sheets via an authenticated `doPost` endpoint.

---

## Features

* **Auto-Expansion (`Read more`):** Detects truncated channel posts, clicks `Read more`, and waits for the DOM to re-render before parsing so contact details at the bottom are never missed.
* **7-Day Sliding Window:** Parses WhatsApp timeline date dividers (`TODAY`, `YESTERDAY`, weekday headers, and formatted dates) and skips posts older than 7 days both client-side and server-side.
* **Smart Field Extraction:** Uses regex heuristics to extract **Position**, **Location**, **Experience**, **Contact** (email or UAE phone/WhatsApp number), and **Raw Text**.
* **Profile Eligibility Filter:** Includes an on-screen toggle (`Filter: My Roles` / `Filter: All Jobs`) that screens posts by role keywords, excluded industry titles, maximum experience thresholds, and gender restrictions.
* **Two-Layer Deduplication:** Generates a DJB2 hash for each message body, caching seen hashes in Tampermonkey storage (`GM_setValue`) and verifying against recent entries in Google Sheets under a `LockService` mutex.
* **Clean Table Auto-Formatting:** Automatically styles headers, freezes Row 1, applies zebra striping, clips multi-line text wrapping (`28px` uniform row height), and sanitizes leading formula characters (`=`, `+`, `-`, `@`) to prevent spreadsheet formula injection.

---

## Architecture

```text
┌─────────────────────────┐      GM_xmlhttpRequest (POST)      ┌──────────────────────────────┐
│   WhatsApp Web Channel  │ ─────────────────────────────────► │  Google Apps Script Web App  │
│  (Tampermonkey Script)  │   JSON Payload + SECRET_TOKEN      │         (doPost Hook)        │
└─────────────────────────┘                                    └──────────────┬───────────────┘
                                                                              │ LockService + Dedupe
                                                                              ▼
                                                               ┌──────────────────────────────┐
                                                               │         Google Sheets        │
                                                               │         ("Jobs" Tab)         │
                                                               └──────────────────────────────┘


Setup & Installation
1. Configure Google Sheets & Apps Script
Create a new Google Sheet and rename the default tab to Jobs.

Open Extensions > Apps Script and paste the contents of apps-script/Code.gs.

Open Project Settings > Script Properties and add a new property:

Property: SECRET_TOKEN

Value: <your-random-secret-token>

Click Deploy > New deployment, select Web app, set Execute as to Me and Who has access to Anyone, then copy the generated Web app URL.

(Optional) Run the formatJobsSheet() function once from the Apps Script editor to initialize headers, filters, and column widths immediately.

2. Install the Tampermonkey Userscript
Install the Tampermonkey browser extension.

Create a new script and paste the contents of userscript/whatsapp_channel_scraper.user.js.

Update the configuration block at the top of the script:

JavaScript
const WEB_APP_URL = '[https://script.google.com/macros/s/YOUR_SCRIPT_ID/exec](https://script.google.com/macros/s/YOUR_SCRIPT_ID/exec)';
const SECRET_TOKEN = 'your-random-secret-token'; // Must match Script Properties
Save the script (Ctrl+S / Cmd+S).

Usage
Open WhatsApp Web and navigate to your target job vacancies channel.

Use the floating controls in the bottom-right corner:

Filter: My Roles / Filter: All Jobs: Toggle eligibility filtering on or off.

Scraper: OFF / Scraper: ON (7d): Activate DOM monitoring.

Scroll up through recent channel posts (up to the 7-day cutoff) to capture historical listings, or keep the tab open to ingest new posts automatically.

Customization
Edit the constants inside whatsapp_channel_scraper.user.js to tailor the filter to your profile:

DAYS_TO_KEEP: Number of days to look back (default: 7).

MAX_YEARS_ALLOWED: Maximum years of experience required before skipping a role (default: 3).

INCLUDE_KEYWORDS: Whitelist of target roles, skills, or domains.

EXCLUDE_TITLE_KEYWORDS: Blacklist of senior titles or unrelated industries to ignore.

Disclaimer
This tool is intended for personal job-search organization and runs strictly inside your active browser session. Avoid aggressive automated scrolling or high-frequency requests to comply with platform usage guidelines.                                                               
