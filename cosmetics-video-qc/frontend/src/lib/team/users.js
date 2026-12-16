/**
 * Team page: accounts and their departments, on the service-role Supabase client.
 * Every function takes the client, so the rules are unit-testable without a network.
 */
import { isBanned, isDepartment, isOwnerUser } from "../access.js";
import { SWITCH_SETTINGS_KEY, switchFromRows } from "../departmentSwitch.js";

// Supabase takes a duration, not "forever": 100 years.
export const BLOCK_DURATION = "876000h";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class TeamError extends Error {
  constructor(message, status = 400) {
    super(message);
    // Written for the owner to read. Never set this from a caught error.
    this.publicMessage = message;
    this.status = status;
  }
}

export async function listAllUsers(supabase) {
  const users = [];
  for (let page = 1; page <= 50; page += 1) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(error.message);
    const batch = data?.users || [];
    users.push(...batch);
    if (batch.length < 200) break;
  }
  return users;
}

export function describeUser(user, ownerEmails, now = Date.now()) {
  let status = "active";
  if (isBanned(user, now)) status = "blocked";
  else if (!user.email_confirmed_at && !user.last_sign_in_at) status = "invited";
  const department = user.app_metadata?.department;
  return {
    id: user.id,
    email: user.email || "",
    department: isDepartment(department) ? department : null,
    status,
    owner: isOwnerUser(user, ownerEmails),
  };
}

function explain(error) {
  const code = String(error?.code || "");
  if (code === "email_exists" || /already (been )?registered/i.test(error?.message || "")) {
    return new TeamError("This email already has an account. Find it in the list and set its department.", 409);
  }
  if (code === "over_email_send_rate_limit" || error?.status === 429) {
    return new TeamError("Supabase is limiting invite emails right now. Wait a while and try again.", 429);
  }
  if (code === "email_address_invalid" || code === "validation_failed") {
    return new TeamError("Supabase did not accept that email address.", 400);
  }
  return new Error(error?.message || "Supabase request failed");
}

export async function invitePerson(supabase, { email, department }) {
  const address = String(email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(address) || address.length > 254) throw new TeamError("Enter a valid email address.");
  if (!isDepartment(department)) throw new TeamError("Choose a department.");

  const { data, error } = await supabase.auth.admin.inviteUserByEmail(address);
  if (error) throw explain(error);
  const id = data?.user?.id;
  if (!id) throw new Error("Supabase did not return the invited user");

  const update = await supabase.auth.admin.updateUserById(id, { app_metadata: { department } });
  if (update.error) {
    throw new TeamError("The invite was sent, but the department was not saved. Set it in the list.", 502);
  }
  return id;
}

export async function updatePerson(supabase, id, body, ownerEmails) {
  const { data, error } = await supabase.auth.admin.getUserById(id);
  if (error || !data?.user) throw new TeamError("That account no longer exists.", 404);
  const user = data.user;
  if (isOwnerUser(user, ownerEmails)) throw new TeamError("The owner account cannot be changed here.");

  const action = body?.action;
  let result;
  if (action === "department") {
    if (body.department !== null && !isDepartment(body.department)) throw new TeamError("Choose a department.");
    result = await supabase.auth.admin.updateUserById(id, { app_metadata: { department: body.department } });
  } else if (action === "block") {
    result = await supabase.auth.admin.updateUserById(id, { ban_duration: BLOCK_DURATION });
  } else if (action === "unblock") {
    result = await supabase.auth.admin.updateUserById(id, { ban_duration: "none" });
  } else if (action === "resend") {
    if (describeUser(user, ownerEmails).status !== "invited") {
      throw new TeamError("This person has already accepted their invite.");
    }
    result = await supabase.auth.admin.inviteUserByEmail(user.email);
  } else {
    throw new TeamError("Unknown action.");
  }
  if (result.error) throw explain(result.error);
}

export async function readSwitch(supabase) {
  const { data, error } = await supabase
    .from("settings")
    .select("value")
    .eq("key", SWITCH_SETTINGS_KEY)
    .limit(1);
  if (error) throw new Error(error.message);
  return switchFromRows(data);
}

export async function writeSwitch(supabase, enabled) {
  if (typeof enabled !== "boolean") throw new TeamError("enabled must be true or false.");
  const { error } = await supabase.from("settings").upsert({
    key: SWITCH_SETTINGS_KEY,
    value: { enabled },
    description: "Whether pages and APIs are limited to each user's department (Team page switch)",
    updated_at: new Date().toISOString(),
  }, { onConflict: "key" });
  if (error) throw new Error(error.message);
}
