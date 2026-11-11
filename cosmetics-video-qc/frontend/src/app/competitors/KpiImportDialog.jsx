"use client";

import { useState } from "react";
import { Upload, X } from "lucide-react";

import { KPI_METRICS, KPI_PLATFORMS, parseCsv, parseHeader, previewRows } from "@/lib/csvImport";
import { adminKeyErrorMessage, withAdminKey } from "@/lib/adminKey";
import { formatCompact } from "@/lib/leaderboard";

/**
 * P14 — the generic CSV uploader: upload -> map columns -> preview -> confirm import.
 *
 * The real export formats are unknown, so this never guesses: the user picks the date
 * column, maps each value column to a metric and chooses the platform and account. The
 * server parses, validates and diffs; this dialog only shows what came back and asks for
 * an explicit confirmation before anything is written.
 */
const MAX_BYTES = 10 * 1024 * 1024;

export default function KpiImportDialog({ accounts = [], onClose, onImported, adminKey = "" }) {
  const [step, setStep] = useState("upload");
  const [file, setFile] = useState(null);
  const [header, setHeader] = useState([]);
  const [sample, setSample] = useState([]);
  const [platform, setPlatform] = useState("instagram");
  const [account, setAccount] = useState(accounts[0]?.name || "");
  const [dateColumn, setDateColumn] = useState(0);
  const [mappings, setMappings] = useState([]);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const chooseFile = async (chosen) => {
    setError(null);
    setResult(null);
    if (!chosen) return;
    if (chosen.size > MAX_BYTES) {
      setError("The file is larger than 10 MB");
      return;
    }
    const text = await chosen.text();
    try {
      const rows = parseCsv(text);
      if (!rows.length) throw new Error("The file is empty");
      setFile(chosen);
      setHeader(parseHeader(rows));
      setSample(rows.slice(1, 4));
      setDateColumn(0);
      setMappings([]);
      setStep("map");
    } catch (parseError) {
      setError(parseError.message);
    }
  };

  const send = async (mode) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("dateColumn", String(dateColumn));
      form.append("mappings", JSON.stringify(mappings));
      form.append("platform", platform);
      form.append("account", account);
      const response = await fetch(`/api/competitors/kpi/import?mode=${mode}`, {
        method: "POST",
        headers: withAdminKey({
          ...(mode === "commit" ? { "x-kpi-confirm": "1" } : {}),
        }, adminKey),
        body: form,
      });
      const json = await response.json();
      if (!response.ok) {
        setResult(json.preview ? { ...json, preview: json.preview } : json);
        setError(adminKeyErrorMessage(response.status, json));
        setStep(json.preview ? "preview" : "map");
        return;
      }
      if (mode === "preview") {
        setResult(json);
        setStep("preview");
      } else {
        setResult(json);
        setStep("done");
        onImported?.(json);
      }
    } catch (sendError) {
      setError(sendError.message);
    } finally {
      setBusy(false);
    }
  };

  const activeMappings = mappings.filter((mapping) => mapping.metric);
  const canPreview = file && activeMappings.length > 0 && account;

  return (
    <div role="dialog" aria-modal="true" aria-label="Import CSV" data-testid="kpi-import-dialog" style={{ position: "fixed", inset: 0, zIndex: 60, display: "grid", placeItems: "center", background: "rgba(2,6,23,0.74)", padding: "20px" }}>
      <div className="glass-panel" style={{ width: "min(900px, 100%)", maxHeight: "88vh", overflow: "auto", padding: "22px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h3 style={{ fontSize: "15px", fontWeight: "800", color: "#fff", display: "flex", alignItems: "center", gap: "8px" }}>
            <Upload size={15} color="#f472b6" /> Import CSV
          </h3>
          <button type="button" aria-label="Close" onClick={onClose} style={{ background: "transparent", border: "1px solid var(--border-subtle)", borderRadius: "7px", color: "var(--text-secondary)", cursor: "pointer", width: "26px", height: "26px", display: "grid", placeItems: "center" }}>
            <X size={14} />
          </button>
        </div>
        <p style={{ fontSize: "11px", color: "var(--text-muted)", margin: "6px 0 14px" }}>
          Step {step === "upload" ? 1 : step === "map" ? 2 : step === "preview" ? 3 : 4} of 4 · the file is parsed on the server and never stored · 10 MB limit · currency is kept as entered.
        </p>

        {error && (
          <p data-testid="kpi-import-error" style={{ fontSize: "11px", color: "#fca5a5", marginBottom: "10px" }}>{error}</p>
        )}

        {step === "upload" && (
          <label style={{ display: "block", padding: "28px", borderRadius: "10px", border: "1px dashed var(--border-subtle)", textAlign: "center", cursor: "pointer" }}>
            <input type="file" accept=".csv,text/csv" data-testid="kpi-import-file" onChange={(event) => chooseFile(event.target.files?.[0])} style={{ display: "none" }} />
            <span style={{ fontSize: "12px", color: "#fff", fontWeight: "700" }}>Choose a CSV file</span>
            <span style={{ display: "block", fontSize: "11px", color: "var(--text-muted)", marginTop: "4px" }}>Any export with a date column and one column per metric.</span>
          </label>
        )}

        {step === "map" && (
          <div data-testid="kpi-import-map">
            <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", marginBottom: "12px" }}>
              <label style={{ fontSize: "11px", color: "var(--text-muted)" }}>Platform
                <select value={platform} onChange={(event) => setPlatform(event.target.value)} data-testid="kpi-import-platform" style={{ display: "block", marginTop: "4px", background: "rgba(255,255,255,0.05)", color: "#fff", border: "1px solid var(--border-subtle)", borderRadius: "6px", padding: "4px 6px", fontSize: "11px" }}>
                  {KPI_PLATFORMS.map((key) => <option key={key} value={key}>{key}</option>)}
                </select>
              </label>
              <label style={{ fontSize: "11px", color: "var(--text-muted)" }}>Account
                <select value={account} onChange={(event) => setAccount(event.target.value)} data-testid="kpi-import-account" style={{ display: "block", marginTop: "4px", background: "rgba(255,255,255,0.05)", color: "#fff", border: "1px solid var(--border-subtle)", borderRadius: "6px", padding: "4px 6px", fontSize: "11px", minWidth: "160px" }}>
                  {accounts.map((entry) => <option key={entry.name} value={entry.name}>{entry.name}</option>)}
                </select>
              </label>
              <label style={{ fontSize: "11px", color: "var(--text-muted)" }}>Date column
                <select value={dateColumn} onChange={(event) => setDateColumn(Number(event.target.value))} data-testid="kpi-import-date" style={{ display: "block", marginTop: "4px", background: "rgba(255,255,255,0.05)", color: "#fff", border: "1px solid var(--border-subtle)", borderRadius: "6px", padding: "4px 6px", fontSize: "11px" }}>
                  {header.map((name, index) => <option key={name} value={index}>{name}</option>)}
                </select>
              </label>
            </div>

            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "11px" }} data-testid="kpi-import-columns">
              <thead>
                <tr style={{ color: "var(--text-muted)", textAlign: "left" }}>
                  <th style={{ padding: "5px 8px" }}>Column</th>
                  <th style={{ padding: "5px 8px" }}>First rows</th>
                  <th style={{ padding: "5px 8px" }}>Import as</th>
                </tr>
              </thead>
              <tbody>
                {header.map((name, index) => (
                  <tr key={name} style={{ borderTop: "1px solid var(--border-subtle)", color: "var(--text-secondary)" }}>
                    <td style={{ padding: "5px 8px" }}>{name}</td>
                    <td style={{ padding: "5px 8px", color: "var(--text-muted)" }}>{sample.map((row) => row[index] ?? "").filter(Boolean).slice(0, 2).join(" · ")}</td>
                    <td style={{ padding: "5px 8px" }}>
                      <select
                        value={mappings.find((mapping) => mapping.column === index)?.metric || ""}
                        onChange={(event) => setMappings((previous) => [
                          ...previous.filter((mapping) => mapping.column !== index),
                          ...(event.target.value ? [{ column: index, metric: event.target.value }] : []),
                        ])}
                        aria-label={`Metric for ${name}`}
                        data-testid={`kpi-import-map-${index}`}
                        style={{ background: "rgba(255,255,255,0.05)", color: "#fff", border: "1px solid var(--border-subtle)", borderRadius: "6px", padding: "3px 6px", fontSize: "11px" }}
                      >
                        <option value="">Do not import</option>
                        {KPI_METRICS.map((metric) => <option key={metric} value={metric}>{metric}</option>)}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <button type="button" disabled={!canPreview || busy} onClick={() => send("preview")} data-testid="kpi-import-preview-button" style={{ marginTop: "14px", padding: "9px 16px", borderRadius: "8px", background: canPreview ? "rgba(244,63,94,0.18)" : "rgba(255,255,255,0.05)", border: "1px solid var(--border-subtle)", color: canPreview ? "#fda4af" : "var(--text-muted)", fontSize: "12px", fontWeight: "700", cursor: canPreview ? "pointer" : "not-allowed" }}>
              {busy ? "Checking..." : "Preview"}
            </button>
          </div>
        )}

        {(step === "preview" || step === "done") && result && (
          <div data-testid="kpi-import-preview">
            {result.parsed !== undefined && (
              <p style={{ fontSize: "11px", color: "var(--text-secondary)", marginBottom: "8px" }}>
                {result.parsed} value{result.parsed === 1 ? "" : "s"} parsed from {result.totalRows} row{result.totalRows === 1 ? "" : "s"}
                {result.errors?.length ? ` · ${result.errors.length} problem${result.errors.length === 1 ? "" : "s"}` : ""}
                {result.diff?.needsConfirmation ? ` · ${result.diff.changed} existing value(s) would change` : ""}
              </p>
            )}

            {result.errors?.length > 0 && (
              <ul data-testid="kpi-import-errors" style={{ margin: "0 0 10px 16px", padding: 0, fontSize: "11px", color: "#fca5a5", maxHeight: "120px", overflow: "auto" }}>
                {result.errors.slice(0, 50).map((line) => <li key={line}>{line}</li>)}
              </ul>
            )}

            {result.diff?.conflicts?.length > 0 && (
              <div data-testid="kpi-import-diff" style={{ marginBottom: "10px", padding: "8px 10px", borderRadius: "8px", border: "1px solid rgba(245,158,11,0.4)", background: "rgba(245,158,11,0.08)", fontSize: "11px", color: "#fbbf24" }}>
                <p style={{ fontWeight: "700" }}>These periods already have a value:</p>
                <ul style={{ margin: "4px 0 0 16px" }}>
                  {result.diff.conflicts.slice(0, 10).map((conflict) => (
                    <li key={`${conflict.metric}-${conflict.periodStart}`}>
                      {conflict.metric} {conflict.periodStart}: {conflict.previous ?? "--"} {"->"} {conflict.next}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {result.preview?.length > 0 && (
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "11px" }} data-testid="kpi-import-rows">
                <thead>
                  <tr style={{ color: "var(--text-muted)", textAlign: "left" }}>
                    <th style={{ padding: "5px 8px" }}>Line</th>
                    <th style={{ padding: "5px 8px" }}>Date</th>
                    <th style={{ padding: "5px 8px" }}>Metric</th>
                    <th style={{ padding: "5px 8px" }}>Value</th>
                  </tr>
                </thead>
                <tbody>
                  {previewRows(result.preview).map((row) => (
                    <tr key={`${row.row}-${row.metric}`} style={{ borderTop: "1px solid var(--border-subtle)", color: "var(--text-secondary)" }}>
                      <td style={{ padding: "5px 8px" }}>{row.row}</td>
                      <td style={{ padding: "5px 8px" }}>{row.periodStart}</td>
                      <td style={{ padding: "5px 8px" }}>{row.metric}</td>
                      <td style={{ padding: "5px 8px" }}>{Number.isFinite(row.value) ? formatCompact(row.value) : row.value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {step === "done" ? (
              <p data-testid="kpi-import-done" style={{ marginTop: "14px", fontSize: "12px", color: "#34d399", fontWeight: "700" }}>
                Imported {result.imported} value(s){result.replaced ? `, replaced ${result.replaced}` : ""}.
              </p>
            ) : (
              <div style={{ display: "flex", gap: "8px", marginTop: "14px" }}>
                <button type="button" onClick={() => setStep("map")} style={{ padding: "8px 14px", borderRadius: "8px", background: "transparent", border: "1px solid var(--border-subtle)", color: "var(--text-secondary)", fontSize: "11px", cursor: "pointer" }}>
                  Back to mapping
                </button>
                <button
                  type="button"
                  onClick={() => send("commit")}
                  disabled={busy || (result.errors?.length > 0)}
                  data-testid="kpi-import-confirm"
                  style={{ padding: "8px 16px", borderRadius: "8px", background: "rgba(244,63,94,0.2)", border: "1px solid rgba(244,63,94,0.5)", color: "#fda4af", fontSize: "12px", fontWeight: "700", cursor: busy ? "wait" : "pointer", opacity: result.errors?.length ? 0.5 : 1 }}
                >
                  {busy ? "Importing..." : "Import"}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
