import { clubLevelCount, receivesClubPush } from "../_shared/club-delivery.ts";
import { adminClient, providerSecretKey } from "../_shared/client.ts";
import { errorResponse, handleOptions, json, secretsMatch } from "../_shared/http.ts";
import { apnsReason, sendAPNSAlert } from "../_shared/apns.ts";
import {
  clubDebugAllowed,
  type ClubNotificationRow,
  clubPushPayload,
  clubPushPreference,
  isClubSendingHour,
} from "../_shared/club.ts";
import { isRejectedDeviceToken } from "../_shared/notification-delivery.ts";

/**
 * Gradey Club's hourly job (pg_cron, `gradey-club-notifications`).
 *
 * 1. Settles every referral whose week is over, which gives new members
 *    their card and queues "you're in" / "level up" notifications.
 * 2. Queues "this month's icon is out" for members who opted in.
 * 3. Between 8:00 and 21:00 in Prague, sends what's queued to each
 *    person's iPhones, iPads and Macs.
 *
 * Until launch, filter by installation so other devices on the same account
 * do not receive a Club push. Debug accounts can use APNs sandbox devices.
 * Only the cron secret or the service role may call it.
 */
interface DeviceRow {
  id: string;
  environment: string;
  token_secret_id: string;
  supports_club: boolean;
  club_level_count: number;
}

Deno.serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;

  try {
    assertInternalCaller(req);
    const supabase = adminClient();

    const { data: settled, error: settleError } = await supabase.rpc("club_settle", {
      p_user_id: null,
    });
    if (settleError) throw settleError;

    const { data: queuedDrops, error: dropError } = await supabase.rpc(
      "club_enqueue_drop_notifications",
    );
    if (dropError) throw dropError;

    const counters = { settled: settled ?? 0, queuedDrops: queuedDrops ?? 0, sent: 0, skipped: 0, failed: 0 };
    if (!isClubSendingHour(new Date())) {
      return json({ ...counters, waiting: true });
    }

    const { data: taken, error: takeError } = await supabase.rpc("club_take_notifications", {
      p_limit: 200,
    });
    if (takeError) throw takeError;
    const notifications = (taken ?? []) as ClubNotificationRow[];
    if (notifications.length === 0) return json(counters);

    const launched = Deno.env.get("CLUB_NOTIFICATIONS") === "on";
    const testers = Deno.env.get("CLUB_DEBUG_ACCOUNT_IDS");
    const userIDs = Array.from(new Set(notifications.map((row) => row.user_id)));

    const { data: preferenceRows, error: preferenceError } = await supabase
      .from("club_preferences")
      .select("user_id,friend_notifications,drop_notifications")
      .in("user_id", userIDs);
    if (preferenceError) throw preferenceError;
    const preferences = new Map(
      (preferenceRows ?? []).map((row) => [row.user_id as string, row]),
    );

    const { data: deviceRows, error: deviceError } = await supabase
      .from("device_push_tokens")
      .select("id,user_id,environment,token_secret_id,supports_club,club_level_count")
      .in("user_id", userIDs)
      .in("platform", ["ios", "macos"])
      .is("invalidated_at", null);
    if (deviceError) throw deviceError;
    const devicesByUser = new Map<string, DeviceRow[]>();
    for (const row of deviceRows ?? []) {
      const list = devicesByUser.get(row.user_id as string) ?? [];
      list.push(row as DeviceRow);
      devicesByUser.set(row.user_id as string, list);
    }

    for (const notification of notifications) {
      const payloads = {
        3: clubPushPayload(notification),
        6: clubPushPayload(notification, 6),
        7: clubPushPayload(notification, 7),
      };
      const preference = preferences.get(notification.user_id);
      const wanted = clubPushPreference(notification.kind) === "drops"
        ? preference?.drop_notifications === true
        : preference?.friend_notifications !== false;
      const allDevices = devicesByUser.get(notification.user_id) ?? [];
      const debug = clubDebugAllowed(notification.user_id, testers);
      const devices = allDevices.filter((device) => receivesClubPush(device, launched, debug));

      let skipReason: string | null = null;
      if (!payloads[3]) skipReason = "unknown_kind";
      else if (allDevices.length > 0 && !devices.length) skipReason = "not_launched";
      else if (!wanted) skipReason = "turned_off";
      else if (devices.length === 0) skipReason = "no_devices";
      if (skipReason) {
        await finish(supabase, notification.id, skipReason);
        counters.skipped += 1;
        continue;
      }

      let delivered = false;
      let lastError: string | null = null;
      let retry = false;
      for (const device of devices) {
        try {
          const token = await readDeviceToken(supabase, device.token_secret_id);
          const response = await sendAPNSAlert({
            token,
            environment: device.environment,
            payload: payloads[clubLevelCount(device.supports_club, device.club_level_count)],
            apnsID: notification.id,
            collapseID: `gradey-club-${notification.id}`,
          });
          if (response.ok) {
            delivered = true;
            continue;
          }
          const reason = await apnsReason(response);
          lastError = `apns_${response.status}${reason ? `_${reason}` : ""}`;
          if (isRejectedDeviceToken(response.status, reason)) {
            await supabase
              .from("device_push_tokens")
              .update({ invalidated_at: new Date().toISOString() })
              .eq("id", device.id);
          } else {
            retry = true;
          }
        } catch (error) {
          lastError = error instanceof Error ? error.message : "apns_network_error";
          retry = true;
        }
      }

      if (delivered || !retry) {
        await finish(supabase, notification.id, delivered ? null : lastError);
        if (delivered) counters.sent += 1;
        else counters.skipped += 1;
      } else {
        // Left unsent: the next run tries again, up to five times.
        await supabase
          .from("club_notifications")
          .update({ last_error: lastError })
          .eq("id", notification.id);
        counters.failed += 1;
      }
    }

    return json(counters);
  } catch (error) {
    return errorResponse(error, "Could not send Gradey Club notifications");
  }
});

async function finish(
  supabase: ReturnType<typeof adminClient>,
  id: string,
  reason: string | null,
) {
  const { error } = await supabase
    .from("club_notifications")
    .update({ sent_at: new Date().toISOString(), last_error: reason })
    .eq("id", id);
  if (error) throw error;
}

async function readDeviceToken(
  supabase: ReturnType<typeof adminClient>,
  secretID: string,
) {
  const { data, error } = await supabase.rpc("read_provider_secret", {
    p_secret_id: secretID,
    p_key: providerSecretKey(),
  });
  if (error) throw error;
  if (typeof data?.token !== "string" || data.token.length === 0) {
    throw new Error("Missing device token");
  }
  return data.token;
}

function assertInternalCaller(req: Request) {
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const cronSecret = Deno.env.get("CRON_SECRET");
  const isServiceRole = !!serviceRoleKey &&
    secretsMatch(req.headers.get("Authorization"), `Bearer ${serviceRoleKey}`);
  const isCron = secretsMatch(req.headers.get("x-cron-secret"), cronSecret);
  if (!isServiceRole && !isCron) {
    throw new Response("Internal dispatcher credentials required", {
      status: 401,
    });
  }
}
