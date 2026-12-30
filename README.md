# Field Kit · Field service PWA

Field Kit demonstrates the path from an assigned field job to an accepted handover. A technician can review a job brief, record required checks, resolve an issue and prepare a protocol even when the connection drops. The example uses original synthetic jobs and runs in Polish and English.

![Field Kit handover with recorded checks, resolved issue and export controls](docs/views/05-handover-desktop.png)

## Try the workflow

1. Open Field Kit online and wait for **Offline ready**. Disconnect the browser and reload. Find `AHU-07` in **Jobs**.
2. Open **Air handling unit inspection** and see the scope, schedule and materials under **Brief**.
3. In **Checks**, mark the seal check **Fail**, add a synthetic observation and save. Mark the other checks **Pass**. Reload while offline to see what the device retained.
4. Open **Issues**, resolve the linked issue and return to **Handover**. The app enables acceptance after the required checks and issue resolution.
5. Accept the job, then export its marked demo protocol as CSV or JSON, or print it.

## Back up and restore local jobs

1. In **Local data**, select **Download backup**. Keep the JSON file as a copy of the saved checks, issues and handovers for all three jobs.
2. With Field Kit open in the receiving browser, open **Local data** and select **Choose backup file**. Save or discard any unfinished edits in this tab first.
3. Review the current and incoming job statuses and acceptance times. Check **Replace all saved demo jobs on this device** and select **Restore backup**. Close the dialog to cancel before selecting **Restore backup**.

Field Kit reads the file on the device and accepts its versioned demo backup format up to 32 KB. The handover JSON is a report for one job. Backups keep original acceptance timestamps and omit tab drafts. Backup notes follow the single-line editor format. If a legacy note contains a line break or null character, the portable export is blocked and the saved record stays intact. Restore replaces every saved demo job, including accepted handovers, in one IndexedDB transaction. If another tab saves after the preview, choose the file again to compare with the current records. The backup works offline once the app shell is available in the receiving browser.

The [English case](https://work.matiushkin.com/en/projects/field-service-pwa) and [Polish case](https://work.matiushkin.com/projects/field-service-pwa) describe the workflow and its acceptance boundaries. [Try the hosted demo](https://work.matiushkin.com/samples/field-kit/?lang=en) or [discuss your field service workflow](https://work.matiushkin.com/en/contact?service=internal-applications&example=projects%2Ffield-service-pwa).

## Workflow views

[Jobs](docs/views/01-jobs-desktop.png) · [Brief](docs/views/02-brief-desktop.png) · [Checks](docs/views/03-checks-desktop.png) · [Issues](docs/views/04-issues-desktop.png) · [Handover](docs/views/05-handover-desktop.png) · [PDF walkthrough](docs/workflow.pdf)

## Run locally

Use Node.js 24 LTS. The application is static and runs locally without an account or runtime dependencies. The server binds to loopback and keeps the same `/samples/field-kit/` path as the hosted version.

```sh
npm ci
npm run dev
```

Open [English](http://127.0.0.1:4206/samples/field-kit/?lang=en) or [Polski](http://127.0.0.1:4206/samples/field-kit/?lang=pl). To test offline mode, open the app once online and wait until it confirms that its shell is cached.

## Verify

```sh
npm test
npx playwright install chromium
npm run test:e2e
```

Node tests cover job rules, exported data, backup validation and the local static server. Chromium checks the real Service Worker cache, offline IndexedDB writes and reload, a portable backup restored offline in a fresh browser context, rejected replacements, update behavior, exports, and the bilingual layout. When changing a precached file, update the cache version in `public/samples/field-kit/sw.js` in the same commit.

Checklist and issue drafts survive navigation, reload, language switching and app updates in the same tab, including offline. Save to commit a draft to the job. If another tab changes the record, review the latest version before restoring the draft. Handover requires saving or discarding this job’s drafts in the current tab.

Field Kit is a local engineering reference for one workflow. Saved records belong to this browser profile and are stored in IndexedDB. Acceptance makes the job read-only in the workflow. Use synthetic notes and keep a backup before clearing site data. Shared accounts, server synchronization and integration with your existing system can be scoped as part of a tailored project.

Copyright © 2026 Ivan Matiushkin. Original source and material are published for inspection. All rights reserved.
