/**
 * P33 — a superseded duplicate must not come back to life through a stale Settings/CSV
 * save. A handle that is already inactive for a brand+platform is forced inactive while a
 * different handle for the same brand+platform is active.
 */
export function preventResurrection(records = [], existingRows = []) {
  return records.map((record) => {
    const name = String(record?.name || "").trim().toLowerCase();
    const platform = String(record?.platform || "").toLowerCase();
    const handle = String(record?.handle || "").trim();
    const sameGroup = (existingRows || []).filter(
      (row) => String(row?.name || "").trim().toLowerCase() === name
        && String(row?.platform || "").toLowerCase() === platform,
    );
    const activeOther = sameGroup.some(
      (row) => row?.is_active === true && String(row?.handle || "").trim() !== handle,
    );
    const thisInactive = sameGroup.some(
      (row) => row?.is_active === false && String(row?.handle || "").trim() === handle,
    );
    if (activeOther && thisInactive) {
      return { ...record, is_active: false };
    }
    return record;
  });
}
