import type { AuthLogRecord, RegLogRecord, UserProfile } from "./databaseService";

interface ParsedStep {
  step?: number;
  time?: string;
  confidence?: number | string;
  score?: number | string;
  logLikelihood?: number | string;
  mean?: number | string;
  variance?: number | string;
  stdDev?: number | string;
  skewness?: number | string;
  kurtosis?: number | string;
  adaptiveThreshold?: number | string;
  zupt?: string;
}

interface ParsedWaveformPoint {
  t: number;
  val: number;
  energy: number;
}

interface ParsedGates {
  normJerk?: number;
  asym?: number;
  excursion?: number;
  crestFactor?: number;
  axisDominance?: number;
  deltaGyro?: number;
}

interface ParsedDetails {
  summary: Record<string, any> | null;
  steps: ParsedStep[];
  waveform: ParsedWaveformPoint[];
  scoresBreakdown: Array<{ slot: number; score: number }>;
  gates: ParsedGates | null;
}

export function parseRecordDetails(rawDetails?: string): ParsedDetails {
  const empty: ParsedDetails = {
    summary: null,
    steps: [],
    waveform: [],
    scoresBreakdown: [],
    gates: null,
  };
  if (!rawDetails) return empty;
  try {
    const parsed = JSON.parse(rawDetails);
    if (Array.isArray(parsed)) {
      return { ...empty, steps: parsed };
    }
    if (parsed && typeof parsed === "object") {
      return {
        summary: parsed.summary || null,
        steps: Array.isArray(parsed.steps) ? parsed.steps : [],
        waveform: Array.isArray(parsed.waveform) ? parsed.waveform : [],
        scoresBreakdown: Array.isArray(parsed.scoresBreakdown) ? parsed.scoresBreakdown : [],
        gates: parsed.gates || null,
      };
    }
  } catch {
    return empty;
  }
  return empty;
}

function drawRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill?: string,
  stroke?: string,
  lineWidth = 1
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
  }
}

function formatNum(v: unknown, digits = 2, fallback = "—"): string {
  if (v === undefined || v === null || v === "") return fallback;
  const n = typeof v === "number" ? v : parseFloat(String(v));
  return Number.isFinite(n) ? n.toFixed(digits) : String(v);
}

/**
 * Merender rincian lengkap log autentikasi atau registrasi ke gambar PNG HD (lebar 1080px).
 */
export function renderLogDetailToPng(
  record: AuthLogRecord | RegLogRecord,
  type: "autentikasi" | "registrasi",
  userProfiles: UserProfile[] = []
): { filename: string; base64DataUrl: string } {
  const isAuth = type === "autentikasi";
  const authRec = isAuth ? (record as AuthLogRecord) : null;
  const regRec = !isAuth ? (record as RegLogRecord) : null;

  const parsed = parseRecordDetails(record.details);
  const lastStep = parsed.steps.length > 0 ? parsed.steps[parsed.steps.length - 1] : null;
  const summary = parsed.summary;

  const titleName = isAuth ? (authRec?.userId || "Unknown") : (regRec?.slotUser || "Slot User");
  const statusStr = isAuth ? (authRec?.status || "FAILED") : (regRec?.statusAkhir || "SUCCESS");
  const isSuccess = statusStr === "SUCCESS";
  const isBypass = statusStr === "BYPASS";

  const rawScore = isAuth ? (authRec?.score ?? summary?.confidenceScore ?? "—") : "5/5";
  const scoreDisplay = isAuth
    ? rawScore === "—" || rawScore === ""
      ? "—"
      : String(rawScore).endsWith("%")
      ? String(rawScore)
      : `${rawScore}%`
    : `${Math.min(regRec?.totalJendela ?? 5, 5)}/5 Jendela`;

  const llDisplay = formatNum(summary?.logLikelihood ?? lastStep?.logLikelihood, 2);
  const thDisplay = formatNum(summary?.adaptiveThreshold ?? lastStep?.adaptiveThreshold, 2);
  const meanDisplay = formatNum(summary?.mean ?? lastStep?.mean, 2);
  const varDisplay = formatNum(summary?.variance ?? lastStep?.variance, 2);
  const cadDisplay = formatNum(summary?.stdDev ?? lastStep?.stdDev, 2);
  const perDisplay = formatNum(summary?.skewness ?? lastStep?.skewness, 0);
  const impDisplay = formatNum(summary?.kurtosis ?? lastStep?.kurtosis, 2);

  // Hitung tinggi kanvas dinamis agar semua bagian tertata rapi tanpa terpotong
  const W = 1080;
  const PAD = 32;
  const INNER_W = W - PAD * 2;
  const hasGates = isAuth && parsed.gates !== null;
  const hasBreakdown = isAuth && parsed.scoresBreakdown.length > 0;
  const rowsToShow = parsed.steps.slice(0, 6);

  let totalH = 128 + 24 + 270 + 20; // header + oscilloscope
  if (isAuth) {
    totalH += 126 + 16; // Evaluasi GHMM row
    if (hasGates) totalH += 68 + 16;
    if (hasBreakdown) totalH += 48 + Math.min(parsed.scoresBreakdown.length, 6) * 34 + 20;
  }
  totalH += 126 + 20; // 5-Feature Vector row
  totalH += 56 + (rowsToShow.length > 0 ? rowsToShow.length * 56 + 16 : 64) + 52; // Table + footer

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = totalH;
  const ctx = canvas.getContext("2d")!;

  // Background keseluruhan
  ctx.fillStyle = "#F8FAFC";
  ctx.fillRect(0, 0, W, totalH);

  // 1. HEADER BAR
  drawRoundRect(ctx, 0, 0, W, 128, 0, "#0F172A");
  drawRoundRect(
    ctx,
    PAD,
    24,
    170,
    24,
    6,
    isAuth ? "#1E3A8A" : "#064E3B",
    isAuth ? "#3B82F6" : "#10B981",
    1
  );
  ctx.fillStyle = "#FFFFFF";
  ctx.font = "bold 12px monospace";
  ctx.fillText(isAuth ? "LOG AUTENTIKASI" : "LOG REGISTRASI", PAD + 14, 40);

  ctx.fillStyle = "#F8FAFC";
  ctx.font = "bold 26px sans-serif";
  ctx.fillText(titleName, PAD, 78);

  ctx.fillStyle = "#94A3B8";
  ctx.font = "13px monospace";
  ctx.fillText(`Waktu: ${record.timestamp || "—"}   |   ID: ${record.id}`, PAD, 104);

  // Status Pill di kanan header
  const pillBg = isSuccess ? "#052E16" : isBypass ? "#1E3A8A" : "#450A0A";
  const pillBorder = isSuccess ? "#22C55E" : isBypass ? "#60A5FA" : "#EF4444";
  const pillText = isSuccess ? "#4ADE80" : isBypass ? "#93C5FD" : "#F87171";
  drawRoundRect(ctx, W - PAD - 210, 30, 210, 68, 12, pillBg, pillBorder, 1.5);
  ctx.fillStyle = pillText;
  ctx.font = "bold 22px monospace";
  ctx.textAlign = "center";
  ctx.fillText(isAuth ? `CIR: ${scoreDisplay}` : statusStr, W - PAD - 105, 62);
  ctx.font = "bold 12px monospace";
  ctx.fillText(statusStr, W - PAD - 105, 84);
  ctx.textAlign = "left";

  let curY = 152;

  // 2. OSILOSKOP DUAL-AXIS
  const oscH = 270;
  drawRoundRect(ctx, PAD, curY, INNER_W, oscH, 14, "#0B1329", "#1E293B", 1.5);
  ctx.fillStyle = "#38BDF8";
  ctx.font = "bold 13px monospace";
  ctx.fillText("OSILOSKOP DUAL-AXIS: AKSELERASI (g) & ROTASI GYRO (rad/s)²", PAD + 20, curY + 26);

  ctx.fillStyle = "#94A3B8";
  ctx.font = "11px monospace";
  ctx.textAlign = "right";
  ctx.fillText(`${parsed.waveform.length} titik sampel · 20 Hz Live`, W - PAD - 20, curY + 26);
  ctx.textAlign = "left";

  const plotX = PAD + 52;
  const plotY = curY + 42;
  const plotW = INNER_W - 104;
  const plotH = oscH - 80;
  const plotCy = plotY + plotH / 2;
  drawRoundRect(ctx, plotX, plotY, plotW, plotH, 8, "#070D1E", "#1E293B", 1);

  // Grid garis horizontal
  ctx.strokeStyle = "rgba(148, 163, 184, 0.14)";
  ctx.lineWidth = 1;
  for (let g = 0; g <= 4; g++) {
    const gy = plotY + (g * plotH) / 4;
    ctx.beginPath();
    ctx.moveTo(plotX, gy);
    ctx.lineTo(plotX + plotW, gy);
    ctx.stroke();
  }

  if (parsed.waveform.length > 1) {
    const wf = parsed.waveform;
    const maxT = Math.max(1.0, wf[wf.length - 1].t || 1);
    const maxEnergy = Math.max(100, ...wf.map((p) => (Number.isFinite(p.energy) ? p.energy : 0)));

    // Garis Akselerasi Linier (Hijau)
    ctx.strokeStyle = "#10B981";
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    wf.forEach((pt, idx) => {
      const px = plotX + ((pt.t || 0) / maxT) * plotW;
      const clampedVal = Math.max(-2.5, Math.min(2.5, Number.isFinite(pt.val) ? pt.val : 0));
      const py = plotCy - (clampedVal / 2.5) * (plotH * 0.44);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Garis Energi Gyro (Biru-Cyan)
    ctx.strokeStyle = "#38BDF8";
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    wf.forEach((pt, idx) => {
      const px = plotX + ((pt.t || 0) / maxT) * plotW;
      const e = Number.isFinite(pt.energy) ? pt.energy : 0;
      const py = plotY + plotH - (e / maxEnergy) * (plotH * 0.9);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    ctx.fillStyle = "#64748B";
    ctx.font = "10px monospace";
    ctx.fillText("+2.5g", PAD + 10, plotY + 12);
    ctx.fillText(" 0.0g", PAD + 10, plotCy + 4);
    ctx.fillText("-2.5g", PAD + 10, plotY + plotH - 4);
    ctx.fillText(`${maxEnergy.toFixed(0)}`, plotX + plotW + 6, plotY + 12);
    ctx.fillText("0", plotX + plotW + 6, plotY + plotH - 4);
  } else {
    ctx.fillStyle = "#64748B";
    ctx.font = "13px monospace";
    ctx.textAlign = "center";
    ctx.fillText("Data gelombang osiloskop tidak tersedia untuk log ini", plotX + plotW / 2, plotCy + 4);
    ctx.textAlign = "left";
  }

  ctx.fillStyle = "#10B981";
  ctx.font = "bold 11px monospace";
  ctx.fillText("— Akselerasi Linier (g) [Kiri]", PAD + 24, curY + oscH - 14);
  ctx.fillStyle = "#38BDF8";
  ctx.fillText("— Energi Rotasi Gyro (rad/s)² [Kanan]", PAD + 260, curY + oscH - 14);

  curY += oscH + 20;

  // 3. EVALUASI GHMM, ACTIVE GATES & BREAKDOWN (KHUSUS AUTENTIKASI)
  if (isAuth) {
    const cardW = (INNER_W - 24) / 3;
    const evalCards = [
      { label: "SKOR KEYAKINAN (CIR)", val: scoreDisplay, color: isSuccess ? "#16A34A" : "#DC2626", sub: isSuccess ? "Lolos Ambang (≥80.0%)" : "Ditolak (<80.0%)" },
      { label: "LOG-LIKELIHOOD (LN αT / T)", val: llDisplay, color: "#2563EB", sub: "Forward Algorithm" },
      { label: "AMBANG DINAMIS (TH)", val: thDisplay, color: "#D97706", sub: "Golden Baseline - 6.5" },
    ];
    evalCards.forEach((c, idx) => {
      const cx = PAD + idx * (cardW + 12);
      drawRoundRect(ctx, cx, curY, cardW, 114, 12, "#FFFFFF", "#CBD5E1", 1);
      ctx.fillStyle = "#64748B";
      ctx.font = "bold 11px monospace";
      ctx.fillText(c.label, cx + 16, curY + 26);
      ctx.fillStyle = c.color;
      ctx.font = "bold 30px monospace";
      ctx.fillText(c.val, cx + 16, curY + 68);
      ctx.fillStyle = "#94A3B8";
      ctx.font = "11px monospace";
      ctx.fillText(c.sub, cx + 16, curY + 94);
    });
    curY += 130;

    if (hasGates && parsed.gates) {
      const g = parsed.gates;
      drawRoundRect(ctx, PAD, curY, INNER_W, 64, 12, "#EFF6FF", "#BFDBFE", 1);
      ctx.fillStyle = "#1E40AF";
      ctx.font = "bold 12px monospace";
      ctx.fillText("ACTIVE PHYSICAL GATES (DIAGNOSTIK KINEMATIKA):", PAD + 16, curY + 24);
      ctx.fillStyle = "#0F172A";
      ctx.font = "bold 13px monospace";
      ctx.fillText(
        `Jerk=${formatNum(g.normJerk, 3)}   |   Asym=${formatNum(g.asym, 2)}   |   Exc=${formatNum(g.excursion, 1)}°   |   CF=${formatNum(g.crestFactor, 2)}   |   Dom=${formatNum(g.axisDominance, 2)}   |   dG=${formatNum(g.deltaGyro, 1)}°/s`,
        PAD + 16,
        curY + 46
      );
      curY += 80;
    }

    if (hasBreakdown) {
      const sorted = [...parsed.scoresBreakdown].sort((a, b) => b.score - a.score).slice(0, 6);
      const boxH = 48 + sorted.length * 34 + 12;
      drawRoundRect(ctx, PAD, curY, INNER_W, boxH, 12, "#FFFFFF", "#CBD5E1", 1);
      ctx.fillStyle = "#0F172A";
      ctx.font = "bold 12px monospace";
      ctx.fillText("BREAKDOWN SKOR KEYAKINAN (CIR) PER SLOT TERDAFTAR", PAD + 16, curY + 26);

      sorted.forEach((item, idx) => {
        const ry = curY + 44 + idx * 34;
        const prof = userProfiles.find((p) => p.slot === item.slot);
        const sName = prof?.name || `Slot 0${item.slot + 1}`;
        const barX = PAD + 260;
        const barW = INNER_W - 360;
        const pct = Math.max(0, Math.min(100, item.score));
        const scCol = pct >= 80 ? "#16A34A" : pct >= 50 ? "#D97706" : "#DC2626";

        ctx.fillStyle = "#334155";
        ctx.font = "bold 12px sans-serif";
        ctx.fillText(`Slot 0${item.slot + 1} · ${sName}`, PAD + 16, ry + 16);

        drawRoundRect(ctx, barX, ry + 6, barW, 12, 6, "#E2E8F0");
        if (pct > 0) {
          drawRoundRect(ctx, barX, ry + 6, Math.max(8, (pct / 100) * barW), 12, 6, scCol);
        }
        ctx.fillStyle = scCol;
        ctx.font = "bold 13px monospace";
        ctx.textAlign = "right";
        ctx.fillText(`${item.score.toFixed(1)}%`, W - PAD - 16, ry + 17);
        ctx.textAlign = "left";
      });
      curY += boxH + 18;
    }
  }

  // 4. VEKTOR CIRI 5-FITUR BIOMETRIK
  const featW = (INNER_W - 40) / 5;
  const featCards = [
    { label: "MEAN GYRO (μ)", val: `${meanDisplay} °/s`, col: "#0F172A" },
    { label: "STD DEV (σ)", val: `${varDisplay} °/s`, col: "#0F172A" },
    { label: "CADENCE (R)", val: `${cadDisplay}%`, col: "#0F172A" },
    { label: "PERIODE (k)", val: `${perDisplay} smp`, col: "#0891B2" },
    { label: "HENTAKAN (ACC)", val: `${impDisplay} %g`, col: "#7C3AED" },
  ];
  featCards.forEach((f, idx) => {
    const fx = PAD + idx * (featW + 10);
    drawRoundRect(ctx, fx, curY, featW, 108, 12, "#FFFFFF", "#CBD5E1", 1);
    ctx.fillStyle = "#64748B";
    ctx.font = "bold 11px monospace";
    ctx.fillText(f.label, fx + 12, curY + 28);
    ctx.fillStyle = f.col;
    ctx.font = "bold 20px monospace";
    ctx.fillText(f.val, fx + 12, curY + 72);
  });
  curY += 128;

  // 5. RINCIAN PER JENDELA LANGKAH
  const tblH = 52 + (rowsToShow.length > 0 ? rowsToShow.length * 56 + 12 : 64);
  drawRoundRect(ctx, PAD, curY, INNER_W, tblH, 12, "#FFFFFF", "#CBD5E1", 1);
  drawRoundRect(ctx, PAD, curY, INNER_W, 44, 12, "#F1F5F9");
  ctx.fillStyle = "#0F172A";
  ctx.font = "bold 12px monospace";
  ctx.fillText("RINCIAN TIAP JENDELA LANGKAH (PER-WINDOW BREAKDOWN)", PAD + 16, curY + 27);

  if (rowsToShow.length === 0) {
    ctx.fillStyle = "#64748B";
    ctx.font = "12px monospace";
    ctx.fillText("Rincian jendela tidak tersedia pada rekaman ini.", PAD + 16, curY + 80);
  } else {
    rowsToShow.forEach((step, idx) => {
      const sy = curY + 52 + idx * 56;
      if (idx > 0) {
        ctx.strokeStyle = "#F1F5F9";
        ctx.beginPath();
        ctx.moveTo(PAD + 12, sy);
        ctx.lineTo(W - PAD - 12, sy);
        ctx.stroke();
      }
      const winNum = step.step ?? idx + 1;
      const confVal = step.confidence ?? step.score;
      const confNum = parseFloat(String(confVal ?? "NaN"));
      const pass80 = Number.isFinite(confNum) && confNum >= 80.0;

      ctx.fillStyle = "#0F172A";
      ctx.font = "bold 13px monospace";
      ctx.fillText(`#${winNum}`, PAD + 16, sy + 24);
      ctx.fillStyle = "#94A3B8";
      ctx.font = "10px monospace";
      ctx.fillText(String(step.time || "").split(" ")[1] || `${(winNum * 1.5).toFixed(1)}s`, PAD + 16, sy + 42);

      ctx.fillStyle = "#334155";
      ctx.font = "12px monospace";
      ctx.fillText(
        `μ: ${formatNum(step.mean, 2)}°/s  ·  σ: ${formatNum(step.variance, 2)}  ·  R: ${formatNum(step.stdDev, 1)}%  ·  k: ${formatNum(step.skewness, 0)} smp  ·  Acc: ${formatNum(step.kurtosis, 1)} %g`,
        PAD + 90,
        sy + 32
      );

      if (isAuth) {
        ctx.fillStyle = pass80 ? "#16A34A" : "#D97706";
        ctx.font = "bold 13px monospace";
        ctx.textAlign = "right";
        ctx.fillText(
          `${Number.isFinite(confNum) ? `${confNum.toFixed(1)}%` : "—"} (LL: ${formatNum(step.logLikelihood, 2)})`,
          W - PAD - 16,
          sy + 32
        );
        ctx.textAlign = "left";
      } else {
        ctx.fillStyle = "#16A34A";
        ctx.font = "bold 12px monospace";
        ctx.textAlign = "right";
        ctx.fillText("VALID (100%)", W - PAD - 16, sy + 32);
        ctx.textAlign = "left";
      }
    });
  }

  // Footer
  ctx.fillStyle = "#94A3B8";
  ctx.font = "11px monospace";
  ctx.fillText("SmartKey Gait Analysis · Snapshot Detail Laporan Biometrik", PAD, totalH - 18);

  const safeName = titleName.replace(/[^a-zA-Z0-9_-]/g, "_").replace(/_+/g, "_").slice(0, 28) || "user";
  const safeTime = (record.timestamp || String(Date.now())).replace(/[^0-9]/g, "").slice(0, 14) || String(Date.now());
  const filename = `smartkey_ss_${type}_${safeName}_${safeTime}.png`;

  return {
    filename,
    base64DataUrl: canvas.toDataURL("image/png"),
  };
}
