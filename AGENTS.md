
- AI calls in edge functions go through supabase/functions/_shared/aiRouter.ts (FreeLLMAPI first, Lovable AI fallback) so providers can change in one place.

- Bybit signing: standard API credentials use server-side HMAC-SHA256 with BYBIT_API_SECRET and v2 signing headers; never auto-select stored RSA keys, because a mismatched key type breaks all authenticated calls. Keep the signing helper independently tested for GET and POST payloads.
- Research agent (strategy research chat) lives in supabase/functions/_shared/researchAgent.ts and is routed via action "research*" inside ai-market-analysis — the Supabase plan has no room for a new function, and it must never import Bybit/exchange code or keys.

- Keep the trading robot mounted across workspace tabs (forceMount with inactive panels hidden) so navigation does not interrupt its timers; use disclosure sections for secondary controls without changing their handlers.

- Validate selected database read policies with supabase/tests/selected_read_permissions.sql through the migration tool; role-switching tests restore identity and preserve all records so access regressions can be checked safely.

- B3 alerts use timestamp-bound HMAC v1 and deterministic event UUIDs; only a relay holds the signing key, preventing stale and cross-instance duplicate alerts.

- B3 pre-entry cards select only unexecuted BUY/SELL signals for the active contract; TradingView examples use condition alerts rather than order-fill placeholders so a fill is not misrepresented as an advance signal.

- Manual chat diagnostics reuse aiRouter with request-local attempt metadata and skip the managed gateway; never return upstream content, URLs or errors, so provider fallbacks can be inspected safely.

- Freshness warnings are display-only and use the signal timestamp, not query completion time; never interpret a successful refresh as a fresh B3 price.
- Demo evaluation reads only the signed-in user's closed paper trades and computes hypothetical costs separately from the ledger; operational demo cycles do not validate strategy profitability.
- FreeLLMAPI URLs are normalized centrally for tunnel roots, /v1 and full completion endpoints; diagnostics use shorter provider timeouts without changing normal chat timeouts.
- The public B3 Cloudflare relay validates the edge-provided TradingView source IP and a bounded B3-only payload before signing, and never returns upstream bodies; source filtering identifies the service, not the TradingView account.
- Trading, ML and market-data edge functions gate callers with supabase/functions/_shared/requireAdmin.ts (signed-in admin or service-role key) and take identity only from the verified token, never from the body.
- Edge Functions are deployed outside CI; on the free plan publish one function at a time with `npx supabase functions deploy <name> --remote=<ref> --use-api --yes` (a bulk deploy can fail with `function.max_count`) and confirm the hardening with an anonymous-key probe returning 401 before considering it live.
- Demo balance, margin and PnL are settled only by the demo_open_position / demo_close_position / demo_reset_account database functions; the browser has no write access to demo balances or trades.
- Auth e-mails (password recovery, confirmation, magic link) follow the project's SITE_URL and redirect allowlist; keep SITE_URL on the published app domain and the production/preview origins listed, or links fall back to localhost and password recovery breaks.
- E2E UI tests seed a synthetic non-anonymous session (e2e/session.ts) because the dashboard requires login; the demo cycle test only runs with E2E_EMAIL/E2E_PASSWORD and never sends real orders.
