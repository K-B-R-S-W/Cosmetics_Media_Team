/** P28: the full-row payload for the ad details route, kept Next-free for unit tests. */
export function detailPayload(row) {
  if (!row) return { status: 404, body: { error: "Ad not found" } };
  return { status: 200, body: { ad: row } };
}
