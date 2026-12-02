---
name: demo-data-sources
description: Adds demo sources (suppliers, manufacturer and supplier part numbers, quotes) to the Sourcing tab of items that a manufacturing company would normally purchase. Reads all items of a workspace (default Items / 57), optionally limited by conditions such as modification date, release status or property values, judges each item, and only touches purchased items that have no sources yet. Use when the user wants sourcing demo data on parts.
---

# Demo data: sources for purchased items

Goal: purchased components (fasteners, bearings, seals, motors, electronics, raw material, standard parts) get believable sources. Made-in-house items (assemblies, machined or fabricated parts, documents, software) are left alone, and so are items that already have any source.

Work from the plm-assistant folder. The local server (`npm start`) does all tenant access; you do the judging and the research. Never write before the user approved the plan.

## 1. Preconditions
`curl -s localhost:8090/api/status` must show `configured` and `loggedIn`. If not, run the **setup** skill first (an expired login also shows up as a token error on the first call).

## 2. Ask the user (at the start, before anything else)
1. **Workspace**: name or ID. Default: Items (57).
2. **Conditions** for selecting items, optional. Offer examples: last modified after/before a date, release status (workflow state), any field value (for example Category = Mechanical, Make or Buy = Buy, Description contains "screw"), title contains. Also ask how many items at most, if the workspace is large.
3. **Purchase indicator**, optional: a field and the value(s) that mark an item as purchased. Default: field `MAKE_OR_BUY`, value `Buy`. Accept several values (for example Buy, Purchased) or another field ID/name. The user can answer "none" to rely on your judgment alone. If the field does not exist in the workspace (check `fields` in the scan result), tell the user and ask again instead of silently ignoring it.
4. **Sources per item** (default 2, max 3) and whether the sources should be **real** (researched on the internet) or **fictitious**. Default: real suppliers and manufacturers where the item is a standard catalog part, fictitious ones for everything else.

## 3. Scan (read only)
```
curl -s -X POST localhost:8090/api/data-sources/scan -H 'Content-Type: application/json' \
  -d '{"workspace":"57","filter":{"state":"Released","modifiedAfter":"2026-01-01","fields":[{"field":"Category","op":"eq","value":"Mechanical"}]}}'
```
Filter keys, all optional: `titleContains`, `modifiedAfter`, `modifiedBefore` (yyyy-mm-dd), `state` (substring of the workflow state), `fields` (`field` is ID or name; `op` is `eq` (default), `ne`, `contains`, `empty`, `notEmpty`); `limit` on the body caps the number of items read. The full result is saved to `work/data-sources-scan.json`.

The result lists per item: title, all filled fields, state, last modified and `sourceCount`. `sourcingExample` shows how an existing source looks in this tenant, if any item has one: use it to see the field names of suppliers and quotes.

Tell the user: items read, matching the conditions, with sources (skipped), without sources (candidates), and `errors`. If a condition field is unknown or the state/date is not exposed, say so rather than guessing.

## 4. Judge the candidates
Only among items with `sourceCount` 0. First apply the purchase indicator from step 2:
- Field value matches one of the purchase values (case-insensitive): classify as **purchase**. Still drop it if it is clearly absurd (for example a document marked Buy) and say so.
- Field has another value (for example Make): classify as **not purchase**. Mention in the table that the indicator decided.
- Field is empty or the indicator is "none": decide with the criteria below.

For these, use title, description, category, make/buy or procurement type, unit of measure, classification and any other property to decide: **would a manufacturing company usually buy this?**
- Purchase: standard and catalog parts, commodity components, electronics, raw material, consumables, purchased sub-assemblies such as motors or pumps.
- Do not purchase: own assemblies and top-level products, parts that the data marks as made, engineered or machined for a specific design, documents, software, packaging specs, tools unless clearly catalog items.
- Unclear: ask the user, or leave out. Do not stretch.

Show the user how many items the indicator decided versus how many you judged yourself, then a compact table of items classified **purchase** and **not purchase** with a few words of reasoning each, and let them move items between the groups.

## 5. Find sources
For each purchased item, 1 to 3 sources (a source is one supplier plus the part numbers):
- **manufacturer** and **manufacturerPartNumber**: the maker of the part. For real standard parts use WebSearch/WebFetch on catalogs (for example distributors and maker sites) and take the actual part number. Never claim a real part number you did not see. If you cannot find one, switch that item to a fictitious source.
- **supplier** and **supplierPartNumber**: the distributor or vendor. Reuse the same few suppliers across items (a demo looks more real with 4 to 8 suppliers than with 40).
- **Fictitious sources** are fully invented: company names that are plausible and obviously not real customers, part numbers in a consistent pattern (for example `HX-M8-30-A2`). Say clearly in the plan which sources are researched and which are invented.
- **quotes**: vary the number per source, 1 to 4, so that sources do not look alike. A source can have a single flat quote, or quantity tiers (for example 1 to 99, 100 to 999, 1000 and up) with the unit price falling as the quantity rises. Lead time, minimum order quantity and price differ per supplier: a local distributor ships fast at a higher price, a manufacturer or overseas supplier is cheaper but slower and often starts at a higher minimum quantity (`minAmount`). Tiers of one source must not overlap (`maxAmount` of one tier is below `minAmount` of the next). Use prices you actually saw for the first tier if you have them, mark the rest as illustrative in the plan. Use the key names and value formats of `sourcingExample` (`minAmount`, `maxAmount`, `leadTime`, `leadTimeMultiplier`, `unitPrice`); do not invent field names. The tenant rejects a quote without `comments`, the server fills in an empty one.

## 6. Plan and review
Save `work/data-sources-plan.json`:
```json
[{ "link": "/api/v3/workspaces/57/items/1234", "title": "Hex bolt M8x30",
   "sources": [{ "supplier": "Fastenal", "website": "https://www.fastenal.com", "supplierPartNumber": "11189", 
                 "manufacturer": "Fastenal", "manufacturerPartNumber": "11189",
                 "quotes": [{ "minAmount": 1,   "maxAmount": 99,   "leadTime": 3, "leadTimeMultiplier": 1, "unitPrice": 0.12 },
                            { "minAmount": 100, "maxAmount": 999,  "leadTime": 5, "leadTimeMultiplier": 1, "unitPrice": 0.09 },
                            { "minAmount": 1000, "maxAmount": 9999, "leadTime": 10, "leadTimeMultiplier": 1, "unitPrice": 0.06 }] }] }]
```
Show the user item, sources (supplier / manufacturer, part numbers), quotes per source (quantity range, price, lead time), and real vs. fictitious. Let them edit before continuing.

## 7. Dry run, pilot, then apply
1. Dry run (default, writes nothing): `curl -s -X POST localhost:8090/api/data-sources/apply -H 'Content-Type: application/json' -d @<(jq '{plan: .}' work/data-sources-plan.json)`. Review `added`, `suppliersCreated` (new records in the Suppliers workspace) and `errors`.
2. After explicit approval, **pilot with one item**: same call with `"dryRun": false, "limit": 1`. Read the item's Sourcing tab back (`GET <link>/views/8/suppliers`) and show the user. The write payloads (source and quote) follow the Fusion Manage API but were not verified against every tenant; if the pilot fails, show the error with its details, fix the payload (compare with `sourcingExample`) and retry. Do not loop blindly.
3. After the pilot is confirmed, apply the rest with `"dryRun": false`.

Missing suppliers are created in the Suppliers workspace (name, website if the field exists). Items that got sources in the meantime are skipped, so re-running is safe.

## 8. Report
Summarize items scanned, skipped (already sourced), judged not purchased, sourced, suppliers created, and failures. Offer to retry failures. Mention that real supplier and manufacturer names are for demo use only.
