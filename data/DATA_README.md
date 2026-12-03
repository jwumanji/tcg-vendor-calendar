# SEA + GCC TCG Vendor Event Calendar: data export

Exported from the Page **"SEA TCG Vendor Event Map 2027+"**
(https://cursor.com/canvas/store-881cd273-a134-4af7-b864-7cd0bb408369/a765aac3-3381-43d9-ae60-e72c275167d9).

- **Last updated:** 16 Nov 2026
- **Refresh:** the weekly scan refreshes the data every Monday at about 9:00 AM Asia/Saigon (UTC+7).
- **Files:** `events.json` (a JSON array with one object per event) and `logos/` (WebP event artwork in its reviewed aspect ratio).

## Counts (97 events)

| Section | Count | What it is |
|---|---|---|
| `timeline` | 78 | Main 2027 timeline: 34 confirmed, 35 estimated, 9 TBA |
| `recurring_sg` | 6 | Recurring smaller Singapore weekend shows with published 2027 dates (Cardian calendar) |
| `watchlist` | 13 | Not yet announced. The Page's grouped HK and MY rows are split into one entry per show. |

On the Page, seven watchlist rows only point back to timeline items: Sandbox Vol 9, FNDM, TCG Con Arabia, Comic Con Arabia / Bahrain Card Show / Geekend, AMAZING CARDNIVAL, the BANDAI Fests and the Pokémon Master Ball Leagues. Those are exported once, under `timeline`. One row is a "nothing found" research note (no Sharjah expo and similar); it is not an event and was not exported.

By country (all sections): Singapore 24, Hong Kong 15, Malaysia 15, Thailand 11, United Arab Emirates 10, Indonesia 9, Vietnam 3, Saudi Arabia 3, Qatar 2, Kuwait 1, Bahrain 1, and 3 region-wide or location-TBA watch items.

## Fields

Unknown values are `null`; nothing is invented.

- `id`, `name`
- `games`: array (split from `games_note`, the original text)
- `section`: `timeline`, `recurring_sg` or `watchlist`
- **Dates**
  - `start_date`, `end_date`: ISO `YYYY-MM-DD`. Set only for confirmed dates; `null` for estimated and TBA events.
  - `event_status` is optional. Its values are `cancelled` and `postponed`. Omit it for scheduled events. Cancellation retains the edition’s dates. Postponement replaces them with any published replacement dates or month, or moves the event to the watchlist until dates are known. The original notice is stored in `date_note`. A dated re-listing by the source clears the status when its edition key, announced replacement schedule, or proximity to the original dates identifies the same edition.
  - `date_status`: `confirmed`, `estimated` or `tba`
  - `date_note`: the Page's date text, including the estimate basis (for example "Est. Mar 2027 (2026: 14–15 Mar)")
  - `estimated_month`: `YYYY-MM`, only when `date_status` is `estimated`. It is the expected month and should not be used as a booking date.
  - `occurrences`: for `recurring_sg` only; every 2027 date pair. `start_date`/`end_date` hold the first one.
- **Location**
  - `city`, `country`, `country_code` (ISO 3166-1 alpha-2), `venue`
  - `region_group`: `SEA/HK`, `UAE` or `GCC (other)`
- `organizer`, `event_type` (Card show, Official play, Pop-culture con, Trade fair)
- **Size**
  - `expected_size`: text with its source year (for example "20,000+ visitors and 100+ vendors at the Sep 2025 edition")
  - `size_note`: longer size text from the Page
  - `size_tier`: S (<2k visitors), M (2–10k), L (10–30k), XL (30k+)
  - `size_tier_estimated`: true when the tier is inferred from venue or format
  - `visitors`, `vendor_count`: numbers from the latest published edition
- **History**
  - `previous_editions`: text
  - `previous_editions_count`, `first_year`
- **Vendor info**
  - `vendor_booths`: whether booths are offered
  - `vendor_application`: how to apply (contact or link)
  - `vendor_deadline`
  - `vendor_milestones` is an optional array of vendor booking dates. Each record has a stable `id` within the event, a `type` (`booking_opens`, `application_closes`, `payment_due`, or `other`), `at`, an IANA organizer `timeZone`, a `label`, a `source` URL or reference, a boolean `verified`, and optional `notes`. Use an ISO datetime with an explicit UTC offset when a time is known. Use `YYYY-MM-DD` for a published date without a time. Keep `vendor_deadline` aligned with the verified booking schedule.
  - `vendor_cost`: text in local currency. A past year's rate is labelled with its year.
  - For `vendor_options`, use `basis: "quote"` for amounts sent by the organizer in response to outreach, and `"published"` for catalogue rates. This-edition quoted packages can suggest Quote received in the planner.
  - For `vendor_documents`, use `kind: "organizer_proposal"` for an organizer's proposal for this edition. It can suggest Quote received after a reply, even while price is pending. Reference documents can omit `kind` or use `"reference"`.
  - `booth_detail`, `contact`
- **Outreach**
  - `outreach` is optional or `null`. An absent record is treated as `not_contacted`.
  - `status`: `not_contacted`, `contacted`, `replied`, `quoted`, or `declined`. The Contacted quick filter includes the last four. Pipeline stages are independent.
  - `method`: `email`, `form`, `instagram_dm`, `other`, or `null`. Records the channel used and is `null` for `not_contacted`.
  - `contact`: email address or web URL used or known, or `null`. `contact_type` is the researched route type (`email`, `form`, `DM`, `none`, or `null` when unresearched).
  - `contacted_at` and `response_at`: ISO `YYYY-MM-DD` dates or `null`. The response date records a reply, quote, or decline separately from the original contact date.
  - `acknowledgement_at`: optional ISO date for an automatic acknowledgement. Keep the event contacted and leave `response_at` empty while awaiting a human reply.
  - `next_action`: optional `reply_to_organizer` for a reply or quote that requires a response from the vendor. `follow_up_due_at` can override the default reminder date. Nudges default to five calendar days after contact, and vendor replies default to the organizer's response date.
  - `message_ref`: optional message or submission identifier, represented by `null` when absent.
  - `quoted_price`: free text or `null`. `notes` is editable free text. Optional `research_notes` holds the separate research notes.
  - `published_booth_price`: free text or `null`, with optional `price_source_url`. The existing event-level `vendor_cost` and `contact` fields retain their original meanings.
- **Scoring**
  - `vendor_score`: 0–100, the Page's Vendor Score; timeline only
  - `shortlist_priority`: 1–3 from the Page
  - `priority_market`: true for Hong Kong, Singapore and Malaysia
  - `priority_market_level`: `top` for HK/SG, `high` for MY
- **Links**
  - `website`
  - `instagram`: profile URL
  - `instagram_followers`: only when independently verified
  - `source_urls`: array
- `description`, `audience`, `fit`: notes from the Page
- **Logo**
  - `logo`: relative path such as `logos/hobbycon.webp`, or `null` (THE SUNDAY CARD SHOW has none)
  - `logo_kind`: `logo` or `poster_or_photo`

Thumbnails can be shared, so one file may serve several events (for example CAPS and NEXUS).

## Dashboard catalogue v1

Publication reads the full shared schedule before UI filters or device edits. The tracker owns the schedule and resolves occurrence identity. Dashboard owns subscriptions, brand assignments and marketing drafts.

| Wire object | Exact members |
| --- | --- |
| Release | `version`, `sourceKey`, `revision`, `complete`, `editionCount`, `occurrenceCount`, `digest`, `editions` |
| Edition | `id`, `title`, `dateStatus`, `estimatedMonth`, `eventStatus`, `archived`, `verification`, `venue`, `city`, `country`, `countryCode`, `occurrences` |
| Occurrence | `id`, `startsOn`, `endsOn`, `venue` |

Edition IDs retain the planner's exact `id`. The title comes from `name`. Nullable text and status fields use JSON null for unknowns. An absent archive flag means false. A nonempty `occurrences` array supplies all weekends. Otherwise a confirmed top-level pair supplies one weekend. Every supplied pair, including a superseded top-level pair, must contain two valid, ordered dates. Both bounds are inclusive venue-local civil dates. Estimates and TBA editions have zero occurrences. Cancelled, postponed and archived editions retain any confirmed schedule.

The occurrence venue contains only the weekend-specific override. A consumer displays the first nonblank occurrence or edition venue, followed by known city and country with repeated components removed. For example, Lantern Deck Fair's January 31–February 2 weekend selects Glass Hall. Its other weekend inherits North Gallery. Missing overrides stay null on the wire.

The fixed source key is `tcg-vendor-calendar`. A complete v1 release uses `version: 1`, `complete: true` and a positive integer revision. Counts cover every edition and occurrence in the snapshot. Edition arrays and their occurrence arrays sort ascending by persistent ID using UTF-16 code-unit order. For the digest, remove the envelope's `digest` member, recursively sort object keys in the same order, and encode compact ECMAScript JSON as UTF-8 without a trailing newline. Compute SHA-256 and render lowercase hexadecimal. The published body uses the same encoding with the digest included.

### Private catalogue state

Local disk is the default store. `TCG_CATALOG_STATE_DIR` selects its private directory outside the project. For private Vercel Blob, select `blob` through `TCG_CATALOG_STORE` and configure `TCG_CATALOG_BLOB_TOKEN` for a dedicated private catalogue store on the publisher and catalogue server. To publish a fictional release there, use `npm run catalog:publish -- --store blob --file tests/fixtures/dashboard-catalogue.json`. Add `--dry-run` to preview it. Production rollout is a separate approved step.

Both stores activate a complete generation through `current.json`. Its revision and digest identify the public payload. The private ledger retains current and retired identities. A reviewed release also retains the validated `baseDigest` and `matches` in a private resolution record. Preserve the pointer and immutable generations together when backing up catalogue state. The API returns only the validated public payload.

Rotate `TCG_CATALOG_READ_TOKEN` on the catalogue server and the consuming worker together. Use a dedicated credential distinct from `CALENDAR_SYNC_TOKEN`, then verify that the replacement can read and the retired credential receives 401. See the [catalogue guide](../README.md#dashboard-catalogue) for publishing, local serving and concurrency behavior.

### Reviewing occurrence changes

1. Run the publisher with `--dry-run` against the intended store. An exact historical date pair or an unambiguous `original_start_date` can identify a weekend. A new weekend receives a random ID. Date holds and withdrawals retain its history.
2. When publication reports ambiguity, compare the edition, proposed dates and candidate IDs with the reviewed source schedule. Correct a mistaken date or supply a known original start in the source. If the schedule is accurate and those fields cannot express the decision, prepare a private JSON resolution file.
3. Set `baseDigest` to the active release’s `digest` from an authenticated GET or the private `current.json`. Set `matches` to an array of objects with `editionId`, `startsOn`, `endsOn` and `occurrenceId`. Use the reported persistent ID for a continuing weekend, or JSON null for a reviewed new weekend. Each entry applies to that exact edition and incoming pair. Unmatched historical IDs stay in the ledger.
4. Repeat the dry run with `--resolutions <path>`, then publish with the same input and resolution file. Publication rejects a stale base digest. Later releases use the recorded decision. A failed review leaves the active release readable.

## Seeding outreach

`outreach-contacts.json` snapshots the 48 researched events from
`/workspace/vendor-outreach/contacts.json`. `outreach-log.json` records actual
outreach in order. The first seven entries are emails sent on 2026-11-19 from
`justin@grailfoxtcg.com`.

After sending a form, append an object to `outreach-log.json` with the existing
event ID, `"status": "contacted"`, `"method": "form"`, the actual
`contacted_at` date, and `message_ref` if available. Omit `contact` to use the
researched route already on the event. The seeded forms use `mtg-sea-r2` and
`comifuro24`. Append further entries for replies
or quotes with the relevant `status`, `response_at`, `message_ref`, `quoted_price`, and `notes`.
Use Saigon calendar dates for outreach and record original timestamps in notes.
Each log entry starts with the follow-up action and due-date override cleared.
Supply either field on the new entry when it applies. An earlier automatic
acknowledgement date stays in the record when a human reply arrives. Run `node scripts/outreach-seed.ts`
with Node 24. The seed rejects unknown IDs before writing and can be rerun
against the same inputs without changing the file again.

The app loads shared outreach from `events.json`, then applies this browser's
saved edits. A newer shared reply takes precedence over the saved status,
dates, message reference, and reminder for an older exchange. Local notes and
other unrelated edits are kept. JSON backups include the browser's outreach
patches. Merge restores prefer imported values for overlapping fields. Older
backups that omit outreach preserve the browser's existing patches.
Scanner imports and scraper updates retain the planner's outreach. Rows with
shared outreach remain addressable if the export omits them or they pass the
scraper's grace period. An unambiguous Scanner replacement keeps the planner
ID and records the export's ID in `scanner_export_id` for later refreshes, even
when the old Scanner row has no shared planner data.

Booking milestones use the same planner event IDs. Refreshes preserve curated
milestones and their vendor notice and add new IDs supplied by the export.
Postponed and cancelled events keep their dates on hold in the editor. Their
milestones stay out of the upcoming strip and calendar exports while that status
applies. Browser edits override shared milestones by milestone ID and appear in
JSON backups under `milestones`. Resetting a shared milestone or deleting a local
addition removes just that browser edit.
Merge restores prefer imported records with matching IDs. Backups from before
this field was added preserve existing booking edits.

## App metadata and publishing

`meta.json` records the source data's `updatedAt` date (ISO `YYYY-MM-DD`).
Update it alongside `events.json` on each data refresh; it drives the displayed
last-updated date and calendar `LAST-MODIFIED` values. It is the source snapshot
date, not the build date or an event's future date. The current value comes from
the export date above. The app deploys on pushes to `main` or a manual workflow
run. There is no scheduled data fetch or rebuild in this repository.

## Scraper discoveries

The 97-event breakdown above describes the 16 November 2026 Scanner export. The merged planner also includes discoveries from public calendars and organisers. On a content change the scanner sets `meta.json.updatedAt` to the refresh date in Asia/Saigon.

| Optional field | Meaning |
| --- | --- |
| `source.id`, `source.name`, `source.url` | Stable adapter ID, source display name and public evidence page. |
| `source.discovered_at` | ISO timestamp of the first sighting, preserved through updates. |
| `source.original_dates` | First published ranges retained when a schedule changes. The original start identifies a single event in calendar exports. |
| `source.previous_dates` | Superseded dated ranges, retained for follow-up notices, cancellation exports and stale venue listings. |
| `source.aliases` | Edition keys corroborated on earlier notices or listings. |
| `original_start_date`, `occurrences[].original_start_date` | First published start used in calendar UIDs when an imported event or one of its weekends moves. Older records use the published start. |
| `source.confidence`, `source.relevance` | Parser confidence and keyword relevance, each on a 0–1 scale. |
| `is_new_find` | True for scraper discoveries; the badge persists across runs. The run report counts first sightings separately. |
| `verification` | Scraped records start as `unverified`. A reviewed find can be marked `verified` and retains that value on refresh. Scanner records may omit this field or use `scanner`. |
| `region_group` | Also accepts `Other` for lower-priority expansion markets, including the Philippines for this planner. |

Dated discoveries enter the timeline. Estimated months are recorded separately from confirmed travel dates. Undated finds enter the watchlist. For a published forecast range, the numeric field holds its lower bound and `expected_size` retains the range and forecast wording. `previous_editions_count` can count documented past listings. A year on the earliest available listing alone does not establish `first_year`. Scraper `vendor_score` and `logo` are null. A vendor link can be an enquiry or expression of interest; a blank application field means the source did not supply one.

Scanner records retain export key order during import and use the export ID
for new events. Existing scraper IDs and their first discovery timestamps
survive parser corrections. Schedule and deploy commands are in the
[scanner instructions](../README.md#scanners).
