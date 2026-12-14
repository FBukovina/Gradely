import { errorResponse, handleOptions, json } from "../_shared/http.ts";
import { requireUser } from "../_shared/client.ts";
import {
  clubDebugAllowed,
  clubErrorCode,
  clubErrorStatus,
  clubGiftCode,
  inviteBaseURL,
  toClubStatus,
} from "../_shared/club.ts";

/**
 * Gradey Club referrals.
 *
 * POST { action: "status" } returns the caller's code, invite link and
 * referrals, settling any whose week is over.
 * POST { action: "issue_gift" } retrieves the authenticated FIFTY member's sole gift.
 * POST { action: "claim_gift", code } redeems it and returns the ordinary Club status.
 * POST { action: "redeem", code } joins the Club through a friend's code and
 * returns the same status. Refusals come back as 409 { error, code }.
 * POST { action: "claim_drop", dropId } keeps this month's Club icon for a
 * member (refused with `not_member` or `drop_closed`).
 * POST { action: "preferences", friends?, drops? } turns Club notifications
 * on or off; a missing field stays as it is.
 * `debugAllowed` is true only for the Gradey IDs in CLUB_DEBUG_ACCOUNT_IDS.
 */
Deno.serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;

  try {
    if (req.method !== "POST") {
      return json({ error: "Method not allowed" }, 405);
    }
    const { supabase, user } = await requireUser(req);
    const body = await req.json().catch(() => ({}));
    const action = body?.action ?? "status";

    if (action === "issue_gift" || action === "claim_gift") {
      const code = clubGiftCode(body.code);
      if (action === "claim_gift" && !code) {
        return json({ error: "invalid_gift", code: "invalid_gift" }, 409);
      }
      const { data, error } = action === "issue_gift"
        ? await supabase.rpc("club_issue_gift", { p_user_id: user.id })
        : await supabase.rpc("club_claim_gift", { p_user_id: user.id, p_code: code });
      if (error) {
        const refusal = clubErrorCode(error);
        if (refusal) return json({ error: refusal, code: refusal }, clubErrorStatus(refusal));
        return json({ error: "Could not process gift" }, 500);
      }
      if (action === "issue_gift") {
        const response = json({ giftCode: data });
        response.headers.set("Cache-Control", "no-store");
        return response;
      }
    } else if (action === "redeem") {
      if (typeof body.code !== "string") {
        return json({ error: "invalid_code", code: "invalid_code" }, 409);
      }
      const { error } = await supabase.rpc("club_redeem_referral", {
        p_user_id: user.id,
        p_code: body.code,
      });
      if (error) {
        const code = clubErrorCode(error);
        if (code) return json({ error: code, code }, clubErrorStatus(code));
        throw error;
      }
    } else if (action === "claim_drop") {
      if (typeof body.dropId !== "string" || body.dropId.length > 32) {
        return json({ error: "drop_closed", code: "drop_closed" }, 409);
      }
      const { error } = await supabase.rpc("club_claim_drop", {
        p_user_id: user.id,
        p_drop_id: body.dropId,
      });
      if (error) {
        const code = clubErrorCode(error);
        if (code) return json({ error: code, code }, clubErrorStatus(code));
        throw error;
      }
    } else if (action === "preferences") {
      const flag = (value: unknown) => typeof value === "boolean" ? value : null;
      const { error } = await supabase.rpc("club_set_preferences", {
        p_user_id: user.id,
        p_friend_notifications: flag(body.friends),
        p_drop_notifications: flag(body.drops),
      });
      if (error) throw error;
    } else if (action !== "status") {
      return json({ error: "Unknown action" }, 422);
    }

    const { data, error } = await supabase.rpc("club_status", {
      p_user_id: user.id,
    });
    if (error) {
      const code = clubErrorCode(error);
      if (code) return json({ error: code, code }, clubErrorStatus(code));
      throw error;
    }

    const status = toClubStatus(data, inviteBaseURL(Deno.env.get("GRADEY_CLUB_INVITE_BASE_URL")));
    let giftUsed: boolean | undefined;
    if (status.qualifiedInvites >= 50) {
      const result = await supabase.from("club_gifts").select("redeemed_at")
        .eq("giver_id", user.id).maybeSingle();
      if (!result.error) giftUsed = Boolean(result.data?.redeemed_at);
    }
    return json({
      ...status,
      giftUsed,
      debugAllowed: clubDebugAllowed(
        user.id,
        Deno.env.get("CLUB_DEBUG_ACCOUNT_IDS"),
      ),
    });
  } catch (error) {
    return errorResponse(error, "Could not load Gradey Club");
  }
});
