import { errorResponse, handleOptions, json } from "../_shared/http.ts";
import { requireUser } from "../_shared/client.ts";

Deno.serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;

  try {
    if (req.method !== "POST") {
      return json({ error: "Method not allowed" }, 405);
    }
    const { supabase, user } = await requireUser(req);
    // Audit rows outlive the profile (their user reference is set to null), and
    // some carry the account's display name. Deleting the account deletes them.
    const { error: auditError } = await supabase
      .from("account_audit_logs")
      .delete()
      .eq("user_id", user.id);
    if (auditError) throw auditError;

    const { error } = await supabase.auth.admin.deleteUser(user.id);
    if (error) throw error;
    return json({});
  } catch (error) {
    return errorResponse(error, "Could not delete Gradey account");
  }
});
