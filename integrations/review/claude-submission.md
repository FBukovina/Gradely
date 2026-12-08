# Claude submission worksheet (do not submit)

Verified against [Submit a connector](https://claude.com/docs/connectors/building/submission) and [Review criteria](https://claude.com/docs/connectors/building/review-criteria).

## Carousel

Capture 3–5 PNGs at least 1,000 px wide, cropped to just the app response. Provide each prompt separately; no prompt in the image. Any aspect ratio; one set for all surfaces; no GIF/video. Use the demo account only.

1. Grades with several subject averages — “Show my estimated subject averages.”
2. Grade preview (baseline and estimate) — “How would a 1 with weight 5 affect Mathematics?”
3. Week timetable with room change — “Show my timetable this week, including room changes.”
4. Absence limit with estimated misses left — “How close is each subject to my absence limit?”

## Portal fields (claude.ai/directory/manage)

1. **Connection:** single server URL `https://gradey.openside.tech/mcp`.
2. **Tools:** confirm synced tools/resources and read-only annotations.
3. **Listing:** name (≤100), one-liner (≤200), description (≤2,000), 1–5 categories, docs URL, published privacy policy URL, support contact, icon, permanent URL slug. Proposed name/slug: Gradey / gradey. Include the unofficial-client disclosure.
4. **Use cases:** school planning and records, account/iPhone prerequisites, reads data only.
5. **Company:** company name, website and primary review contact.
6. **Authentication:** required OAuth. CIMD/public-client or DCR; no Anthropic-held client secret.
7. **Data handling:** disclose third-party school providers and proxy relationship truthfully; answer questions about health data and sponsored content.
8. **Test & launch:** confirm every tool tested in Inspector or Claude. No credentials in the portal; authorized reviewer access only through the requested review channel.
9. **Compliance:** seven acknowledgments (directory guidelines, first-party API usage, financial transactions, AI media generation, prompt injection, conversation data collection, public docs). Do not attest until the school API access basis is resolved.
10. **Review and submit:** verify details, attachments and any surfaced warnings; leave unsubmitted.
