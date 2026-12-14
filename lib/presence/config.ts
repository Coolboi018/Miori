// Shared presence config — kept separate so lib/presence modules never
// import each other in a cycle (discord <-> art).
export const DISCORD_APP_ID = '1527940752099901531';

// The presence card's IDENTITY.
//
// Discord does not update a card in place when this changes — it drops the old
// card and animates a new one in. That is the "the RPC disappears for a couple
// of seconds, then comes back with the new screen" report: one session, one
// OP3 per change, no clear on the wire, but the card is re-created because its
// identity moved. Browsing used to send `type: 0` ('Playing Miori') while every
// other screen sent `type: 3` carrying that screen's own title as the activity
// name, so EVERY navigation changed the identity.
//
// Both fields are fixed for the whole app now. Everything that actually varies
// per screen rides in `details`/`state`/`assets` — the fields Discord updates
// in place on the card that is already on screen.
export const APP_NAME = 'Miori';
/** 'Watching' — apt for an anime client, and one value for the whole app so
 * the Playing/Watching switch never re-creates the card. */
export const ACTIVITY_TYPE = 3;

/**
 * TOKEN-BASED LOGIN IS OFF (14 Dec, user decision). The sanctioned OAuth grant
 * is the ONLY credential now; the old account-token login stays in the code, on
 * disk and in the router, but nothing reads it any more.
 *
 * WHY IT IS A SWITCH AND NOT A DELETION. The code is deliberately kept safe:
 * the WebView login (`app/discord-login-legacy.tsx`), `saveDiscordToken`, the
 * bare-token branch of `getDiscordToken`, the v10 client-shaped identify and
 * the account-wide status PATCH all still exist and still compile. Flip this to
 * `true` and everything works exactly as it did before this change.
 *
 * WHAT TURNING IT OFF COSTS. `getDiscordToken` returns null when there is no
 * OAuth session, so a phone with only a stored account token shows Discord as
 * not connected (the Accounts row offers Log in) instead of quietly using the
 * old credential. That is the point: no self-bot credential is ever read.
 */
export const LEGACY_TOKEN_LOGIN = false;
