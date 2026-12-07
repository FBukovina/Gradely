# Reviewer setup (draft)

1. Release owner: enable the synthetic school in the BFF with `GRADEY_DEMO_ENABLED=true`, `GRADEY_DEMO_USERNAME`, and `GRADEY_DEMO_PASSWORD`. Configure values only in the deployment secret manager. Do not use a real account or reuse school credentials.
2. Connect to `https://gradey.openside.tech/mcp` as a custom app in ChatGPT or a custom connector in Claude. Choose **Demo school** on Gradey’s authorization page. There is no MFA, Apple account or iPhone needed for demo review.
3. OpenAI: provide demo access only in the secure review form. Claude: do not put credentials in its portal; give synthetic access through the review channel if a reviewer requests it. Do not include credentials in ZIPs, screenshots, test prompts, commits or ordinary issue reports.
4. Run [the shared cases](test-cases.md). Use the output’s demo label to confirm it’s not real school data. Disconnect afterward. Expired demo sessions can be re-created by signing in again.
