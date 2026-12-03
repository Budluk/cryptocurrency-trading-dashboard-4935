
- AI calls in edge functions go through supabase/functions/_shared/aiRouter.ts (FreeLLMAPI first, Lovable AI fallback) so providers can change in one place.

- Bybit signing: standard API credentials use server-side HMAC-SHA256 with BYBIT_API_SECRET and v2 signing headers; never auto-select stored RSA keys, because a mismatched key type breaks all authenticated calls. Keep the signing helper independently tested for GET and POST payloads.
- Research agent (strategy research chat) lives in supabase/functions/_shared/researchAgent.ts and is routed via action "research*" inside ai-market-analysis — the Supabase plan has no room for a new function, and it must never import Bybit/exchange code or keys.

- Keep the trading robot mounted across workspace tabs (forceMount with inactive panels hidden) so navigation does not interrupt its timers; use disclosure sections for secondary controls without changing their handlers.

- Validate selected database read policies with supabase/tests/selected_read_permissions.sql through the migration tool; role-switching tests restore identity and preserve all records so access regressions can be checked safely.

- B3 alerts use timestamp-bound HMAC v1 and deterministic event UUIDs; only a relay holds the signing key, preventing stale and cross-instance duplicate alerts.

- B3 pre-entry cards select only unexecuted BUY/SELL signals for the active contract; TradingView examples use condition alerts rather than order-fill placeholders so a fill is not misrepresented as an advance signal.

- Manual chat diagnostics reuse aiRouter with request-local attempt metadata and skip the managed gateway; never return upstream content, URLs or errors, so provider fallbacks can be inspected safely.
