"use client";

// The serial camera view shared by the Stock Out lorry page, the Stock Out job page and Stock In
// verification: the picture with its scan frame, Torch and Zoom where the phone allows them, and
// why the camera did not start. The camera runs while this is shown (see serial-scanner.ts for the
// scan-accuracy steps).

import { useEffect, useRef, useState } from "react";
import { startSerialScanner, type SerialScanner } from "./serial-scanner";
import styles from "./warehouse.module.css";

export default function SerialCamera({ onRead }: { onRead: (serial: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  // The latest handler, so a read always uses the page's current state.
  const onReadRef = useRef(onRead);
  useEffect(() => {
    onReadRef.current = onRead;
  });
  const [ctl, setCtl] = useState<SerialScanner | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [torchOn, setTorchOn] = useState(false);
  const [zoom, setZoom] = useState<number | null>(null);
  // Snap: one full-resolution photo decoded carefully, for a label the live picture misses.
  const [snapping, setSnapping] = useState(false);
  const [snapNote, setSnapNote] = useState<string | null>(null);
  // A label with two barcodes close together (S/N and P/C): every code read is listed here,
  // staff remove the wrong one(s) with ✕ and Add the rest. New reads wait while it is open.
  const [picks, setPicks] = useState<string[] | null>(null);
  const picksOpen = useRef(false);
  const handleCodes = (codes: string[]) => {
    if (picksOpen.current || !codes.length) return;
    if (codes.length === 1) {
      onReadRef.current(codes[0]);
      return;
    }
    picksOpen.current = true;
    setPicks(codes);
  };
  const handleCodesRef = useRef(handleCodes);
  useEffect(() => {
    handleCodesRef.current = handleCodes;
  });
  const closePicks = (add: string[]) => {
    picksOpen.current = false;
    setPicks(null);
    add.forEach((code) => onReadRef.current(code));
  };

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let cancelled = false;
    let scanner: SerialScanner | null = null;
    startSerialScanner(video, (codes) => handleCodesRef.current(codes))
      .then((started) => {
        if (cancelled) {
          started.stop();
          return;
        }
        scanner = started;
        setCtl(started);
        setZoom(started.zoom?.value ?? null);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Camera could not start. Use the barcode gun or type the serial.");
      });
    return () => {
      cancelled = true;
      scanner?.stop();
    };
  }, []);

  return (
    <>
      {/* The whole picture shows (not cropped), so the frame marks exactly the band read */}
      <div className={styles.serialCamStage}>
        <video ref={videoRef} className={styles.serialCamVideo} playsInline autoPlay muted />
        <div className={styles.serialCamBand} aria-hidden />
      </div>
      {error && (
        <div style={{ padding: "12px 14px", background: "rgba(0,0,0,0.65)", borderRadius: "6px", margin: "8px" }}>
          <div style={{ fontSize: "22px", marginBottom: "2px" }}>📸</div>
          <strong style={{ color: "#f87171", fontSize: "12px" }}>Camera Notice:</strong>
          <div style={{ fontSize: "11px", color: "#e2e8f0", marginTop: "2px" }}>{error}</div>
        </div>
      )}
      {ctl && (
        <div className={styles.serialCamTools}>
          <button
            type="button"
            className={styles.serialCamTorch}
            disabled={snapping || picks !== null}
            onClick={async () => {
              setSnapping(true);
              setSnapNote(null);
              const codes = await ctl.snap().catch(() => [] as string[]);
              setSnapping(false);
              if (codes.length) handleCodes(codes);
              else setSnapNote("No barcode found in the photo. Hold the phone steady, a little further back, with the label level across the frame, and snap again.");
            }}
          >
            {snapping ? "Reading…" : "📸 Snap"}
          </button>
          {ctl.torch && (
            <button
              type="button"
              className={`${styles.serialCamTorch} ${torchOn ? styles.serialCamTorchOn : ""}`}
              onClick={async () => {
                if (await ctl.setTorch(!torchOn)) setTorchOn(!torchOn);
              }}
              aria-pressed={torchOn}
            >
              🔦 Torch
            </button>
          )}
          {ctl.zoom && zoom !== null && (
            <label className={styles.serialCamZoom}>
              Zoom
              <input
                type="range"
                min={ctl.zoom.min}
                max={ctl.zoom.max}
                step={ctl.zoom.step}
                value={zoom}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setZoom(v);
                  void ctl.setZoom(v);
                }}
              />
              <span>{zoom.toFixed(1)}×</span>
            </label>
          )}
        </div>
      )}
      {picks && (
        <div className={styles.serialPick} role="dialog" aria-label="Pick the serial">
          <strong className={styles.serialPickTitle}>{picks.length} barcodes found. Tap ✕ on the wrong one, then Add.</strong>
          <ul className={styles.serialPickList}>
            {picks.map((code) => (
              <li key={code} className={styles.serialPickItem}>
                <span className={styles.serialPickCode}>{code}</span>
                <button
                  type="button"
                  className={styles.serialPickRemove}
                  aria-label={`Remove ${code}`}
                  title="Not this one"
                  onClick={() => setPicks((cur) => (cur ? cur.filter((c) => c !== code) : cur))}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
          {picks.length === 0 && <p className={styles.serialPickEmpty}>All removed. Cancel and scan again.</p>}
          <div className={styles.serialPickActions}>
            <button type="button" className={styles.serialPickCancel} onClick={() => closePicks([])}>
              Cancel
            </button>
            <button
              type="button"
              className={styles.serialPickAdd}
              disabled={picks.length === 0}
              onClick={() => closePicks(picks)}
            >
              Add{picks.length > 1 ? ` ${picks.length}` : ""}
            </button>
          </div>
        </div>
      )}
      {snapNote && (
        <div style={{ padding: "8px 12px", background: "rgba(0,0,0,0.65)", borderRadius: "6px", margin: "6px 0 0", fontSize: "11px", color: "#fde68a" }}>
          {snapNote}
        </div>
      )}
    </>
  );
}
