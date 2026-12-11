import { adminClient, requireUser } from "../_shared/client.ts";
import {
  corsHeaders,
  errorResponse,
  handleOptions,
  json,
} from "../_shared/http.ts";

Deno.serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;

  try {
    if (req.method !== "GET" && req.method !== "POST") {
      return json({ error: "Method not allowed" }, 405);
    }
    const { supabase, user } = await requireUser(req);

    const [
      profile,
      preferences,
      linkedAccounts,
      webSessions,
      markFingerprints,
      newMarkEvents,
      gradeHistory,
      auditLogs,
      clubCode,
      clubReferrals,
      clubMember,
      clubDropClaims,
      clubPreferences,
    ] = await Promise.all([
      supabase
        .from("profiles")
        .select(
          "id,email,full_name,avatar_url,active_school_account_id,created_at,updated_at",
        )
        .eq("id", user.id)
        .maybeSingle(),
      supabase
        .from("notification_preferences")
        .select("*")
        .eq("user_id", user.id)
        .maybeSingle(),
      fetchAllOwnedRows(
        supabase,
        "linked_accounts",
        user.id,
        "id,user_id,provider,provider_user_id,base_url,display_name,school_name,canteen_name,status,notifications_enabled,last_polled_at,last_synced_at,next_poll_at,failure_count,action_required_reason,created_at,updated_at",
      ),
      fetchAllOwnedRows(
        supabase,
        "web_sessions",
        user.id,
        "id,user_id,linked_account_id,provider,provider_user_id,base_url,student_name,class_name,school_name,browser_name,os_name,device_label,created_at,last_active_at,rotated_at,expires_at,revoked_at,revoke_reason",
      ),
      fetchAllOwnedRows(
        supabase,
        "mark_fingerprints",
        user.id,
        "id,user_id,linked_account_id,provider,subject_id,provider_mark_id,fingerprint,source,first_seen_at",
      ),
      fetchAllOwnedRows(
        supabase,
        "new_mark_events",
        user.id,
        "id,user_id,linked_account_id,fingerprint_id,provider,subject_id,subject_abbrev,subject_name,mark_text,notification_title,notification_body,created_at,delivered_at,delivery_due_at,quiet_hours_deferred_at,quiet_delivery_key,delivery_targets_created_at,delivery_attempt_count,last_attempt_at,last_delivery_error,suppressed_at,suppression_reason",
      ),
      fetchAllOwnedRows(
        supabase,
        "grade_history_events",
        user.id,
        "id,user_id,linked_account_id,provider,subject_id,subject_abbrev,subject_name,average_value,mark_count,average_delta,mark_count_delta,event_type,captured_at,created_at",
      ),
      fetchAllOwnedRows(
        supabase,
        "account_audit_logs",
        user.id,
        "id,user_id,linked_account_id,event_name,metadata,created_at",
      ),
      supabase
        .from("club_referral_codes")
        .select("code,created_at")
        .eq("user_id", user.id)
        .maybeSingle(),
      // Your own side of each Gradey Club referral. The friend's Gradey ID
      // and the school account fingerprint stay out of the export.
      supabase
        .from("club_referrals")
        .select("referrer_id,referee_id,status,created_at,qualifies_at,qualified_at,voided_at")
        .or(`referrer_id.eq.${user.id},referee_id.eq.${user.id}`)
        .order("created_at", { ascending: true })
        .limit(1000),
      supabase
        .from("club_members")
        .select("member_number,member_since,founding")
        .eq("user_id", user.id)
        .maybeSingle(),
      supabase
        .from("club_drop_claims")
        .select("drop_id,claimed_at")
        .eq("user_id", user.id)
        .order("claimed_at", { ascending: true }),
      supabase
        .from("club_preferences")
        .select("friend_notifications,drop_notifications,updated_at")
        .eq("user_id", user.id)
        .maybeSingle(),
    ]);

    if (profile.error) throw profile.error;
    if (preferences.error) throw preferences.error;
    if (clubCode.error) throw clubCode.error;
    if (clubReferrals.error) throw clubReferrals.error;
    if (clubMember.error) throw clubMember.error;
    if (clubDropClaims.error) throw clubDropClaims.error;
    if (clubPreferences.error) throw clubPreferences.error;

    const clubReferralRows = (clubReferrals.data ?? []) as {
      referrer_id: string | null;
      referee_id: string | null;
      status: string;
      created_at: string;
      qualifies_at: string;
      qualified_at: string | null;
      voided_at: string | null;
    }[];
    const clubReferral = (row: typeof clubReferralRows[number]) => ({
      status: row.status,
      createdAt: row.created_at,
      qualifiesAt: row.qualifies_at,
      qualifiedAt: row.qualified_at,
      voidedAt: row.voided_at,
    });

    const payload = {
      schemaVersion: 4,
      exportedAt: new Date().toISOString(),
      profile: profile.data,
      linkedAccounts,
      webSessions,
      notificationPreferences: preferences.data,
      markFingerprints,
      newMarkEvents,
      gradeHistoryEvents: gradeHistory,
      accountAuditLogs: auditLogs,
      gradeyClub: {
        code: clubCode.data?.code ?? null,
        codeCreatedAt: clubCode.data?.created_at ?? null,
        friendsInvited: clubReferralRows
          .filter((row) => row.referrer_id === user.id)
          .map(clubReferral),
        joinedViaInvite: clubReferralRows
          .filter((row) => row.referee_id === user.id)
          .map(clubReferral)[0] ?? null,
        member: clubMember.data
          ? {
            number: clubMember.data.member_number,
            since: clubMember.data.member_since,
            foundingMember: clubMember.data.founding,
          }
          : null,
        monthlyIcons: (clubDropClaims.data ?? []).map((row) => ({
          icon: row.drop_id,
          collectedAt: row.claimed_at,
        })),
        notifications: clubPreferences.data
          ? {
            friends: clubPreferences.data.friend_notifications,
            monthlyIcons: clubPreferences.data.drop_notifications,
            updatedAt: clubPreferences.data.updated_at,
          }
          : null,
      },
    };

    return new Response(JSON.stringify(payload, null, 2), {
      status: 200,
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="gradey-data-${
          new Date().toISOString().slice(0, 10)
        }.json"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return errorResponse(error, "Could not export Gradey account data");
  }
});

async function fetchAllOwnedRows(
  supabase: ReturnType<typeof adminClient>,
  table: string,
  userID: string,
  columns: string,
) {
  const rows: Record<string, unknown>[] = [];
  let cursor: string | null = null;

  while (true) {
    let query = supabase
      .from(table)
      .select(columns)
      .eq("user_id", userID)
      .order("id", { ascending: true })
      .limit(500);
    if (cursor) query = query.gt("id", cursor);

    const { data, error } = await query;
    if (error) throw error;
    const page = (data ?? []) as unknown as Record<string, unknown>[];
    rows.push(...page);

    if (page.length < 500) break;
    const nextCursor = page.at(-1)?.id;
    if (typeof nextCursor !== "string" || nextCursor === cursor) {
      throw new Error(`Could not paginate ${table}`);
    }
    cursor = nextCursor;
  }

  return rows;
}
