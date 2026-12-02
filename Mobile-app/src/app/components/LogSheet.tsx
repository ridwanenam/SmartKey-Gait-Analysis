import { useState, useEffect, useCallback } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  X,
  Download,
  Trash2,
  RefreshCw,
  Eye,
  HardDrive,
  ShieldCheck,
  Pencil,
  Camera,
  ArrowLeft,
  UserX,
  Plus,
  FileSpreadsheet,
} from "lucide-react";
import {
  databaseService,
  AuthLogRecord,
  RegLogRecord,
  SystemLogRecord,
  UserProfile,
  IntruderSlot,
} from "../services/databaseService";
import { LogDetailModal } from "./LogDetailModal";
import { ExportService } from "../services/exportService";
import { renderLogDetailToPng, parseRecordDetails } from "../services/logScreenshotService";
import { useBLE } from "../context/BLEContext";
import { useDialog } from "../context/CustomDialogContext";

type TabType = "autentikasi" | "registrasi" | "sistem";

interface FocusedEntity {
  kind: "slot" | "intruder";
  id: number;
  name: string;
  regLog?: RegLogRecord;
}

const MONO = "JetBrains Mono, monospace";
const SANS = "Inter, sans-serif";

function isBypassAuthRecord(r: AuthLogRecord): boolean {
  return Boolean(
    r.status === "BYPASS" ||
      (r.userId && (r.userId.toLowerCase().includes("bypass") || r.userId === "PIN_BYPASS"))
  );
}

function matchAuthLogsForName(entityName: string, logs: AuthLogRecord[]): AuthLogRecord[] {
  const target = entityName.trim().toLowerCase();
  if (target.length < 2) return [];
  return logs.filter((r) => {
    if (isBypassAuthRecord(r)) return false;
    const uid = (r.userId || "").trim().toLowerCase();
    return uid === target || uid.includes(target);
  });
}

function detectSampleTypeLabel(name: string): string {
  if (/sandal|\bsl\b/i.test(name)) return "Sandal";
  if (/sepatu|\bsp\b/i.test(name)) return "Sepatu";
  return "Umum";
}

function csvCell(v: unknown): string {
  const s = v === undefined || v === null ? "" : String(v);
  return `"${s.replace(/"/g, '""')}"`;
}

function formatNumCsv(v: unknown, digits = 3): string {
  if (v === undefined || v === null || v === "") return "";
  const n = typeof v === "number" ? v : parseFloat(String(v));
  return Number.isFinite(n) ? n.toFixed(digits) : "";
}

function buildSampleExtractCsv(
  entries: Array<{
    kategori: "REGISTER" | "PENYUSUP";
    slotLabel: string;
    name: string;
    regLog?: RegLogRecord;
    auths: AuthLogRecord[];
  }>
): string {
  let csv =
    "No,Kategori,Slot_Grup,Nama_Profil,Tipe_Nama,Jenis_Log,Percobaan_Ke,Waktu,Skor_CIR,Status,Log_Likelihood,Mean_Gyro,StdDev_Gyro,Cadence,Periode,Hentakan,Jerk,Asym,Excursion,CF,AxisDom\r\n";
  let rowNo = 1;

  const appendRow = (
    kategori: string,
    slotLabel: string,
    name: string,
    jenisLog: string,
    trialNo: string | number,
    timestamp: string,
    score: string,
    status: string,
    rawDetails?: string
  ) => {
    const parsed = parseRecordDetails(rawDetails);
    const s = parsed.summary;
    const last = parsed.steps.length > 0 ? parsed.steps[parsed.steps.length - 1] : null;
    const g = parsed.gates;

    const row = [
      rowNo++,
      csvCell(kategori),
      csvCell(slotLabel),
      csvCell(name),
      csvCell(detectSampleTypeLabel(name)),
      csvCell(jenisLog),
      csvCell(trialNo),
      csvCell(timestamp),
      csvCell(score),
      csvCell(status),
      csvCell(formatNumCsv(s?.logLikelihood ?? last?.logLikelihood, 2)),
      csvCell(formatNumCsv(s?.mean ?? last?.mean, 3)),
      csvCell(formatNumCsv(s?.variance ?? last?.variance, 3)),
      csvCell(formatNumCsv(s?.stdDev ?? last?.stdDev, 3)),
      csvCell(formatNumCsv(s?.skewness ?? last?.skewness, 1)),
      csvCell(formatNumCsv(s?.kurtosis ?? last?.kurtosis, 3)),
      csvCell(formatNumCsv(g?.normJerk, 3)),
      csvCell(formatNumCsv(g?.asym, 2)),
      csvCell(formatNumCsv(g?.excursion, 1)),
      csvCell(formatNumCsv(g?.crestFactor, 2)),
      csvCell(formatNumCsv(g?.axisDominance, 2)),
    ];
    csv += row.join(",") + "\r\n";
  };

  for (const entry of entries) {
    if (entry.regLog) {
      appendRow(
        entry.kategori,
        entry.slotLabel,
        entry.name,
        "REGISTRASI",
        0,
        entry.regLog.timestamp,
        "5/5",
        entry.regLog.statusAkhir,
        entry.regLog.details
      );
    }
    entry.auths.forEach((a, idx) => {
      appendRow(
        entry.kategori,
        entry.slotLabel,
        entry.name,
        "AUTENTIKASI",
        idx + 1,
        a.timestamp,
        String(a.score ?? "—"),
        a.status,
        a.details
      );
    });
  }

  return csv;
}

interface LogSheetProps {
  open: boolean;
  onClose: () => void;
  isDevMode?: boolean;
}

function renderTimestamp(ts: string) {
  if (!ts) return <span className="text-[0.62rem] text-slate-400 font-mono">—</span>;
  const parts = ts.trim().split(/[,\s]+/);
  if (parts.length >= 2) {
    const datePart = parts[0];
    const timePart = parts.slice(1).join(" ");
    return (
      <div className="flex flex-col leading-[1.25] text-left">
        <span className="text-[0.62rem] text-slate-700 font-semibold tracking-tight">{datePart}</span>
        <span className="text-[0.56rem] text-slate-400 font-mono">{timePart}</span>
      </div>
    );
  }
  return <span className="text-[0.62rem] text-slate-600 font-mono">{ts}</span>;
}

export function LogSheet({ open, onClose, isDevMode = false }: LogSheetProps) {
  const {
    connectionState,
    sendCommand,
    addLog,
    syncFlashUsers,
    deleteFlashUser,
    formatFlashMemory,
    flashSyncVersion,
  } = useBLE();
  const { showAlert, showConfirm, showPrompt, toast } = useDialog();
  const [tab, setTab] = useState<TabType>("autentikasi");

  // Jika Mode Pengembang nonaktif saat berada di tab sistem, kembalikan ke tab autentikasi
  useEffect(() => {
    if (!isDevMode && tab === "sistem") {
      setTab("autentikasi");
    }
  }, [isDevMode, tab]);

  // State log dari SQLite
  const [authLogs, setAuthLogs] = useState<AuthLogRecord[]>([]);
  const [regLogs, setRegLogs] = useState<RegLogRecord[]>([]);
  const [systemLogs, setSystemLogs] = useState<SystemLogRecord[]>([]);
  const [userProfiles, setUserProfiles] = useState<UserProfile[]>([]);
  const [intruderSlots, setIntruderSlots] = useState<IntruderSlot[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isSyncingFlash, setIsSyncingFlash] = useState(false);
  const [isExportingSS, setIsExportingSS] = useState(false);

  // State Checkbox Multi-selection
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // State Mode Admin: Fokus riwayat auth per nama register / penyusup
  const [focusedEntity, setFocusedEntity] = useState<FocusedEntity | null>(null);
  const [entitySelectedIds, setEntitySelectedIds] = useState<string[]>([]);

  // State Picker untuk menautkan log autentikasi ke slot Penyusup
  const [assignPickerIntruder, setAssignPickerIntruder] = useState<IntruderSlot | null>(null);
  const [assignSelectedIds, setAssignSelectedIds] = useState<string[]>([]);

  // State Detail Modal
  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [selectedRecord, setSelectedRecord] = useState<AuthLogRecord | RegLogRecord | null>(null);
  const [selectedType, setSelectedType] = useState<"autentikasi" | "registrasi">("autentikasi");

  // Jika Mode Admin/Pengembang dimatikan, keluar dari sub-view admin
  useEffect(() => {
    if (!isDevMode) {
      setFocusedEntity(null);
      setEntitySelectedIds([]);
      setAssignPickerIntruder(null);
    }
  }, [isDevMode]);

  // Fungsi memuat data dari SQLite
  const loadLogsFromSQLite = useCallback(async () => {
    setIsLoading(true);
    try {
      if (tab === "autentikasi") {
        const [data, profiles] = await Promise.all([
          databaseService.getAuthLogs(),
          databaseService.getUserProfiles(),
        ]);
        setAuthLogs(data);
        setUserProfiles(profiles);
      } else if (tab === "registrasi") {
        const [data, profiles, auths, intruders] = await Promise.all([
          databaseService.getRegLogs(),
          databaseService.getUserProfiles(),
          databaseService.getAuthLogs(),
          databaseService.getIntruderSlots(),
        ]);
        setRegLogs(data);
        setUserProfiles(profiles);
        setAuthLogs(auths);
        setIntruderSlots(intruders);
      } else if (tab === "sistem") {
        const data = await databaseService.getSystemLogs();
        setSystemLogs(data);
      }
      setSelectedIds([]);
    } catch (err) {
      console.error("Gagal membaca log dari SQLite:", err);
    } finally {
      setTimeout(() => setIsLoading(false), 250);
    }
  }, [tab]);

  // Muat data saat sheet terbuka, ganti tab, atau terjadi pembaruan flash hardware
  useEffect(() => {
    if (open) {
      loadLogsFromSQLite().then(() => {
        setIsSyncingFlash(false);
        setIsLoading(false);
      });
    }
  }, [open, tab, flashSyncVersion, loadLogsFromSQLite]);

  // Tombol Refresh / Sync Flash: Sinkronisasi data slot dengan Flash RP2040 (hanya aktif di tab registrasi saat BLE terhubung)
  const handleRefresh = async () => {
    if (tab !== "registrasi" || connectionState !== "connected" || isLoading || isSyncingFlash) return;
    setIsLoading(true);
    setIsSyncingFlash(true);
    try {
      await syncFlashUsers();
      // Jeda agar BLE dan SQLite selesai sinkronisasi jika event FLASH_SYNC_DONE tertunda
      setTimeout(async () => {
        await loadLogsFromSQLite();
        setIsSyncingFlash(false);
        setIsLoading(false);
      }, 800);
    } catch (err) {
      console.error("Gagal sinkronisasi flash:", err);
      setIsSyncingFlash(false);
      setIsLoading(false);
    }
  };

  // Ganti tab & reset pilihan
  const handleTabChange = (newTab: TabType) => {
    setTab(newTab);
    setSelectedIds([]);
    setFocusedEntity(null);
    setEntitySelectedIds([]);
    setAssignPickerIntruder(null);
  };

  // Checkbox Selection Helpers
  const currentLogs = tab === "autentikasi" ? authLogs : tab === "registrasi" ? regLogs : systemLogs;
  const currentIds = currentLogs.map((l) => l.id);
  const isAllSelected = currentIds.length > 0 && currentIds.every((id) => selectedIds.includes(id));
  const isSomeSelected = selectedIds.length > 0;

  const toggleSelectAll = () => {
    if (isAllSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(currentIds);
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]
    );
  };

  // Ganti / Rename User ID untuk riwayat log autentikasi
  const handleRenameAuthLog = async (rec: AuthLogRecord) => {
    const currentName = rec.userId || "Unknown / Rejected";
    const newName = await showPrompt({
      title: "Ganti Label / User ID",
      message: `Ubah label atau kondisi langkah untuk sesi ini:\n(Waktu: ${rec.timestamp}, Skor: ${rec.score || "—"})\n\nContoh: "jalan biasa", "jalan agak cepat", "saku jaket"`,
      defaultValue: currentName,
      placeholder: "Contoh: jalan biasa",
      confirmText: "Simpan Label",
    });
    if (!newName || !newName.trim() || newName.trim() === currentName) return;

    const trimmed = newName.trim();
    try {
      await databaseService.updateAuthLogUserId(rec.id, trimmed);
      setAuthLogs((prev) =>
        prev.map((a) => (a.id === rec.id ? { ...a, userId: trimmed } : a))
      );
      addLog({
        type: "system",
        status: "Info",
        message: `Label User ID autentikasi diubah menjadi "${trimmed}".`,
      });
      toast.success(`Label User ID diubah menjadi "${trimmed}"`);
    } catch (err) {
      console.error("Gagal update user id log:", err);
      showAlert({
        title: "Gagal Mengubah Label",
        message: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    }
  };

  // Ganti / Rename User ID massal untuk beberapa log autentikasi terpilih
  const handleBatchRenameAuthLogs = async () => {
    if (tab !== "autentikasi" || selectedIds.length === 0) return;

    const selectedRecords = authLogs.filter((r) => selectedIds.includes(r.id));
    if (selectedRecords.length === 0) return;

    const uniqueNames = Array.from(new Set(selectedRecords.map((r) => r.userId || "")));
    const defaultValue = uniqueNames.length === 1 ? uniqueNames[0] : "";

    const newName = await showPrompt({
      title: `Ganti Nama (${selectedRecords.length} Log Terpilih)`,
      message: `Masukkan label atau User ID baru untuk ${selectedRecords.length} log autentikasi terpilih sekaligus:\n\nContoh: "Budi - Sandal", "jalan biasa", "saku jaket"`,
      defaultValue,
      placeholder: "Masukkan nama / label baru",
      confirmText: "Simpan Semua",
    });
    if (!newName || !newName.trim()) return;

    const trimmed = newName.trim();
    const targetIds = selectedRecords.map((r) => r.id);
    try {
      await databaseService.updateAuthLogsUserId(targetIds, trimmed);
      const targetIdSet = new Set(targetIds);
      setAuthLogs((prev) =>
        prev.map((a) => (targetIdSet.has(a.id) ? { ...a, userId: trimmed } : a))
      );
      setSelectedIds([]);
      addLog({
        type: "system",
        status: "Info",
        message: `Label User ID untuk ${targetIds.length} log autentikasi diubah menjadi "${trimmed}".`,
      });
      toast.success(`${targetIds.length} log diubah menjadi "${trimmed}"`);
    } catch (err) {
      console.error("Gagal update massal user id log:", err);
      showAlert({
        title: "Gagal Mengubah Label",
        message: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    }
  };

  // Hapus single row slot registrasi
  const handleDeleteSingleSlot = async (rec: RegLogRecord) => {
    if (connectionState !== "connected") {
      showAlert({
        title: "Bluetooth Belum Terhubung",
        message: "Perangkat Smart Key belum terhubung via Bluetooth!\n\nUntuk menghapus profil registrasi, sambungkan Bluetooth terlebih dahulu agar data model biometrik di Flash memori RP2040 ikut terhapus secara sinkron.",
        type: "warning",
      });
      return;
    }

    const match = rec.slotUser.match(/Slot\s+(\d+)/i);
    const slotIdx = match ? parseInt(match[1], 10) - 1 : -1;

    const confirmed = await showConfirm({
      title: "Hapus Profil Registrasi",
      message: `Apakah Anda yakin ingin menghapus "${rec.slotUser}"?\n\nProfil ini akan dihapus dari memori Flash RP2040 dan database aplikasi secara permanen.`,
      confirmText: "Ya, Hapus",
      danger: true,
    });

    if (confirmed) {
      if (slotIdx >= 0 && slotIdx < 6) {
        await deleteFlashUser(slotIdx);
      }
      await databaseService.deleteLogsByIds("registrasi", [rec.id]);
      await loadLogsFromSQLite();
      toast.success("Profil registrasi berhasil dihapus");
    }
  };

  // Hapus langsung dari badge slot Flash
  const handleDeleteSlotDirect = async (slotIdx: number, userName: string) => {
    if (connectionState !== "connected") {
      showAlert({
        title: "Bluetooth Belum Terhubung",
        message: "Perangkat Smart Key belum terhubung via Bluetooth!\n\nSambungkan Bluetooth terlebih dahulu agar slot di Flash memori RP2040 dapat dihapus.",
        type: "warning",
      });
      return;
    }

    const confirmed = await showConfirm({
      title: `Hapus Slot 0${slotIdx + 1}`,
      message: `Hapus Slot 0${slotIdx + 1} (${userName}) dari Flash memori RP2040 dan database aplikasi secara permanen?`,
      confirmText: "Ya, Hapus Slot",
      danger: true,
    });

    if (confirmed) {
      await deleteFlashUser(slotIdx);
      await loadLogsFromSQLite();
      toast.success(`Slot 0${slotIdx + 1} (${userName}) berhasil dihapus`);
    }
  };

  // Ganti / Rename User Slot di Registrasi & Flash Memory RP2040
  const handleRenameSlotDirect = async (slotIdx: number, currentName: string) => {
    if (connectionState !== "connected") {
      showAlert({
        title: "Bluetooth Belum Terhubung",
        message: "Perangkat Smart Key belum terhubung via Bluetooth!\n\nUntuk mengubah nama profil slot, sambungkan Bluetooth terlebih dahulu agar nama di memori Flash RP2040 ikut terupdate secara sinkron.",
        type: "warning",
      });
      return;
    }

    const newName = await showPrompt({
      title: `Ganti Nama Slot 0${slotIdx + 1}`,
      message: `Masukkan nama profil atau kondisi langkah untuk Slot 0${slotIdx + 1}:\nContoh: "ridwan biasa", "ridwan cepat", "ayah"`,
      defaultValue: currentName,
      placeholder: "Nama profil pengguna...",
      confirmText: "Simpan Nama",
    });
    if (!newName || !newName.trim() || newName.trim() === currentName) return;

    const trimmed = newName.trim();
    try {
      // 1. Simpan ke database lokal SQLite
      await databaseService.saveUserProfile(slotIdx, trimmed);
      await databaseService.updateRegLogSlotName(slotIdx, trimmed);

      // 2. Jika perangkat sedang terhubung via Bluetooth, sinkronkan ke chip Flash RP2040
      if (connectionState === "connected") {
        await sendCommand(`RENAME:${slotIdx}:${trimmed}`);
      }

      await loadLogsFromSQLite();
      addLog({
        type: "system",
        status: "Success",
        message: `Nama Slot 0${slotIdx + 1} diubah menjadi "${trimmed}".${connectionState === "connected" ? " Disinkronkan ke Flash RP2040." : " (Lokal)"}`,
      });
      toast.success(`Nama Slot 0${slotIdx + 1} diubah menjadi "${trimmed}"`);
    } catch (err) {
      console.error("Gagal mengubah nama slot registrasi:", err);
      showAlert({
        title: "Gagal Mengubah Nama Slot",
        message: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    }
  };

  // Hapus log dari SQLite (Bisa batch terpilih atau hapus semua)
  const handleDeleteLogs = async () => {
    const tabName = tab === "autentikasi" ? "Log Autentikasi" : tab === "registrasi" ? "Log Registrasi" : "Log Sistem";

    // Proteksi khusus tab Registrasi: Wajib terkoneksi BLE agar Flash memory RP2040 ikut terhapus
    if (tab === "registrasi") {
      if (connectionState !== "connected") {
        showAlert({
          title: "Bluetooth Belum Terhubung",
          message: "Perangkat Smart Key belum terhubung via Bluetooth!\n\nUntuk menghapus profil registrasi, sambungkan Bluetooth terlebih dahulu agar data model biometrik di Flash memori perangkat ikut terhapus secara sinkron.",
          type: "warning",
        });
        return;
      }
    }

    if (isSomeSelected) {
      const confirmed = await showConfirm({
        title: `Hapus ${selectedIds.length} Data Terpilih`,
        message: `Apakah Anda yakin ingin menghapus ${selectedIds.length} data terpilih dari ${tabName}? Tindakan ini tidak dapat dibatalkan.`,
        confirmText: "Ya, Hapus Data",
        danger: true,
      });

      if (confirmed) {
        if (tab === "registrasi") {
          // Sinkronkan penghapusan slot ke Flash RP2040
          const logsToDelete = regLogs.filter((r) => selectedIds.includes(r.id));
          for (const r of logsToDelete) {
            const match = r.slotUser.match(/Slot\s+(\d+)/i);
            if (match) {
              const slotIdx = parseInt(match[1], 10) - 1; // 1-indexed ke 0-indexed
              if (slotIdx >= 0 && slotIdx < 6) {
                await deleteFlashUser(slotIdx);
              }
            }
          }
        }

        await databaseService.deleteLogsByIds(tab, selectedIds);
        setSelectedIds([]);
        await loadLogsFromSQLite();
        toast.success(`${selectedIds.length} data dari ${tabName} berhasil dihapus`);
      }
    } else {
      const confirmed = await showConfirm({
        title: `Hapus Seluruh ${tabName}`,
        message: `Apakah Anda yakin ingin menghapus SELURUH ${tabName} dari database?${
          tab === "registrasi" ? "\n\nPerhatian: Seluruh model biometrik di Flash memori RP2040 juga akan diformat bersih!" : ""
        }`,
        confirmText: "Ya, Hapus Semua",
        danger: true,
      });

      if (confirmed) {
        if (tab === "registrasi") {
          await formatFlashMemory();
        }

        await databaseService.clearLogs(tab);
        setSelectedIds([]);
        await loadLogsFromSQLite();
        toast.success(`Seluruh ${tabName} berhasil dibersihkan`);
      }
    }
  };

  // Unduh CSV dari data SQLite aktual (Mendukung Android Native & Web)
  const downloadCSV = async () => {
    let csv = "";
    const dateStr = new Date().toISOString().split("T")[0];
    const filename = `smartkey_log_${tab}_${dateStr}.csv`;

    if (tab === "autentikasi") {
      csv = "No,Waktu,User ID,Skor Confident,Status,Catatan\r\n";
      const logsToExport = isSomeSelected ? authLogs.filter((r) => selectedIds.includes(r.id)) : authLogs;
      logsToExport.forEach((r, i) => {
        csv += `${i + 1},"${r.timestamp}","${r.userId}","${r.score}","${r.status}","${r.message || ''}"\r\n`;
      });
    } else if (tab === "registrasi") {
      csv = "No,Waktu,Slot User,Total Langkah,Status Akhir,Pesan\r\n";
      const logsToExport = isSomeSelected ? regLogs.filter((r) => selectedIds.includes(r.id)) : regLogs;
      logsToExport.forEach((r, i) => {
        csv += `${i + 1},"${r.timestamp}","${r.slotUser}","${Math.min(r.totalJendela, 5)}/5","${r.statusAkhir}","${r.message || ''}"\r\n`;
      });
    } else if (tab === "sistem") {
      csv = "No,Waktu,Status,Pesan\r\n";
      const logsToExport = isSomeSelected ? systemLogs.filter((r) => selectedIds.includes(r.id)) : systemLogs;
      logsToExport.forEach((r, i) => {
        csv += `${i + 1},"${r.timestamp}","${r.status}","${r.message}"\r\n`;
      });
    }

    await ExportService.exportCSV(filename, csv);
  };

  const openDetail = (rec: AuthLogRecord | RegLogRecord, type: "autentikasi" | "registrasi") => {
    setSelectedRecord(rec);
    setSelectedType(type);
    setDetailModalOpen(true);
  };

  // Batch SS Detail PNG dari tab Autentikasi (semua log non-bypass terpilih)
  const selectedNonBypassAuthLogs = tab === "autentikasi"
    ? authLogs.filter((r) => selectedIds.includes(r.id) && !isBypassAuthRecord(r))
    : [];

  const handleBatchScreenshotAuth = async (records: AuthLogRecord[]) => {
    const validRecords = records.filter((r) => !isBypassAuthRecord(r));
    if (validRecords.length === 0) {
      toast.info("Pilih minimal 1 log autentikasi gait untuk di-SS");
      return;
    }
    setIsExportingSS(true);
    try {
      const items = validRecords.map((r) => renderLogDetailToPng(r, "autentikasi", userProfiles));
      await ExportService.exportMultipleImages(items);
    } catch (err) {
      console.error("Gagal batch screenshot detail:", err);
      toast.error("Gagal membuat screenshot detail");
    } finally {
      setIsExportingSS(false);
    }
  };

  // Ekstrak seluruh sampel Register (Slot 01-06) + 2 Slot Penyusup ke CSV terstruktur
  const handleExtractAllSamples = async () => {
    const entries: Parameters<typeof buildSampleExtractCsv>[0] = [];

    [0, 1, 2, 3, 4, 5].forEach((slotIdx) => {
      const profile = userProfiles.find((p) => p.slot === slotIdx);
      const matchingLog = regLogs.find((r) => r.slotUser.includes(`Slot ${slotIdx + 1}`));
      if (!profile && !matchingLog) return;
      const userName = profile?.name || (matchingLog?.slotUser.match(/\((.*?)\)/)?.[1] ?? `User ${slotIdx + 1}`);
      const regTime = matchingLog?.timestamp || profile?.registeredAt || "-";
      const regLog: RegLogRecord = matchingLog || {
        id: `flash_slot_${slotIdx}`,
        timestamp: regTime,
        slotUser: `Slot ${slotIdx + 1} (${userName})`,
        totalJendela: 5,
        statusAkhir: "SUCCESS",
        message: `Profil Flash Hardware Aktif (${userName})`,
        details: "",
      };
      entries.push({
        kategori: "REGISTER",
        slotLabel: `Slot 0${slotIdx + 1}`,
        name: userName,
        regLog,
        auths: matchAuthLogsForName(userName, authLogs),
      });
    });

    intruderSlots.forEach((slot) => {
      const auths = matchAuthLogsForName(slot.name, authLogs);
      if (auths.length > 0) {
        entries.push({
          kategori: "PENYUSUP",
          slotLabel: `Penyusup 0${slot.id}`,
          name: slot.name,
          auths,
        });
      }
    });

    if (entries.length === 0) {
      toast.info("Belum ada sampel register atau penyusup untuk diekstrak");
      return;
    }

    const csv = buildSampleExtractCsv(entries);
    const dateStr = new Date().toISOString().split("T")[0];
    await ExportService.exportCSV(`smartkey_ekstrak_sampel_${dateStr}.csv`, csv);
  };

  // Rename slot penyusup (lokal SQLite)
  const handleRenameIntruderSlot = async (slot: IntruderSlot) => {
    const newName = await showPrompt({
      title: `Ganti Nama Penyusup 0${slot.id}`,
      message: `Masukkan nama atau label untuk Slot Penyusup 0${slot.id} (hanya disimpan lokal di Mode Admin, tidak masuk Flash RP2040):\nContoh: "Penyusup A (Sepatu)", "Jaket Budi"`,
      defaultValue: slot.name,
      placeholder: "Nama slot penyusup...",
      confirmText: "Simpan Nama",
    });
    if (!newName || !newName.trim() || newName.trim() === slot.name) return;

    const trimmed = newName.trim();
    const updated = await databaseService.saveIntruderSlotName(slot.id, trimmed);
    setIntruderSlots(updated);
    if (focusedEntity?.kind === "intruder" && focusedEntity.id === slot.id) {
      setFocusedEntity({ ...focusedEntity, name: trimmed });
    }
    toast.success(`Penyusup 0${slot.id} diubah menjadi "${trimmed}"`);
  };

  // Assign log autentikasi yang dipilih ke slot penyusup
  const handleOpenAssignPicker = (slot: IntruderSlot) => {
    setAssignPickerIntruder(slot);
    setAssignSelectedIds([]);
  };

  const handleConfirmAssignToIntruder = async () => {
    if (!assignPickerIntruder || assignSelectedIds.length === 0) return;
    const targetName = assignPickerIntruder.name;
    for (const logId of assignSelectedIds) {
      await databaseService.updateAuthLogUserId(logId, targetName);
    }
    const refreshedAuths = await databaseService.getAuthLogs();
    setAuthLogs(refreshedAuths);
    toast.success(`${assignSelectedIds.length} log ditautkan ke "${targetName}"`);
    setAssignPickerIntruder(null);
    setAssignSelectedIds([]);
  };

  // Data fokus riwayat per nama register / penyusup
  const focusedAuthLogs = focusedEntity ? matchAuthLogsForName(focusedEntity.name, authLogs) : [];
  const focusedAllSelected =
    focusedAuthLogs.length > 0 && focusedAuthLogs.every((r) => entitySelectedIds.includes(r.id));

  const toggleEntitySelectAll = () => {
    if (focusedAllSelected) {
      setEntitySelectedIds([]);
    } else {
      setEntitySelectedIds(focusedAuthLogs.map((r) => r.id));
    }
  };

  const toggleEntitySelect = (id: string) => {
    setEntitySelectedIds((prev) => (prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]));
  };

  const handleExtractFocusedEntity = async () => {
    if (!focusedEntity) return;
    const selected = entitySelectedIds.length > 0
      ? focusedAuthLogs.filter((r) => entitySelectedIds.includes(r.id))
      : focusedAuthLogs;
    const csv = buildSampleExtractCsv([
      {
        kategori: focusedEntity.kind === "slot" ? "REGISTER" : "PENYUSUP",
        slotLabel: focusedEntity.kind === "slot" ? `Slot 0${focusedEntity.id + 1}` : `Penyusup 0${focusedEntity.id}`,
        name: focusedEntity.name,
        regLog: focusedEntity.regLog,
        auths: selected,
      },
    ]);
    const safeName = focusedEntity.name.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 24) || "sampel";
    const dateStr = new Date().toISOString().split("T")[0];
    await ExportService.exportCSV(`smartkey_sampel_${safeName}_${dateStr}.csv`, csv);
  };

  return (
    <>
      <AnimatePresence>
        {open && (
          <>
            <motion.div
              className="fixed inset-0 z-40"
              style={{ background: "rgba(30,41,59,0.45)", backdropFilter: "blur(3px)" }}
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              onClick={onClose}
            />
            <motion.div
              className="fixed bottom-0 left-0 right-0 md:bottom-6 md:left-1/2 md:-translate-x-1/2 md:max-w-3xl md:w-full z-50 rounded-t-3xl md:rounded-2xl overflow-hidden flex flex-col"
              style={{ background: "#FFFFFF", boxShadow: "0 -8px 40px rgba(30,41,59,0.18)", maxHeight: "90dvh" }}
              initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }}
              transition={{ type: "spring", damping: 28, stiffness: 300 }}
            >
              {/* Grab handle */}
              <div className="flex justify-center pt-3 pb-1 shrink-0">
                <div className="w-10 h-1 rounded-full" style={{ background: "#CBD5E1" }} />
              </div>

              {/* Header */}
              <div className="px-4 pt-2 pb-3 shrink-0" style={{ borderBottom: "1px solid #F1F5F9" }}>
                <div className="flex items-center justify-between mb-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <p style={{ color: "#1E293B", fontFamily: SANS, fontWeight: 700, fontSize: "0.9rem" }}>
                        Riwayat Log Lokal (SQLite)
                      </p>
                      <span
                        className="px-1.5 py-0.5 rounded text-[0.55rem] font-bold"
                        style={{ background: "#EFF6FF", color: "#2563EB", border: "1px solid #BFDBFE", fontFamily: MONO }}
                      >
                        PERSISTEN
                      </span>
                    </div>
                    <p style={{ color: "#64748B", fontFamily: MONO, fontSize: "0.6rem", marginTop: 1 }}>
                      Database Internal: smart_gait_lock_db
                    </p>
                  </div>
                  <button
                    onClick={onClose}
                    className="w-7 h-7 rounded-full flex items-center justify-center text-slate-500 hover:bg-slate-100 transition-colors cursor-pointer"
                    style={{ background: "#F1F5F9" }}
                  >
                    <X size={14} />
                  </button>
                </div>

                {/* 3 Tabs Bersih */}
                <div className="flex p-1.5 rounded-xl gap-1 overflow-x-auto" style={{ background: "#F1F5F9" }}>
                  {[
                    { id: "autentikasi", label: "Log Autentikasi", color: "#2563EB" },
                    { id: "registrasi", label: "Log Registrasi", color: "#16A34A" },
                    { id: "sistem", label: "Log Sistem", color: "#7C3AED" },
                  ].map((t) => {
                    const isSystemDisabled = t.id === "sistem" && !isDevMode;
                    return (
                      <button
                        key={t.id}
                        onClick={() => !isSystemDisabled && handleTabChange(t.id as TabType)}
                        disabled={isSystemDisabled}
                        title={isSystemDisabled ? "Mode Pengembang Diperlukan untuk Melihat Log Sistem" : undefined}
                        className={`flex-1 py-2 px-3 rounded-lg text-center transition-all shrink-0 ${
                          isSystemDisabled ? "cursor-not-allowed opacity-40" : "cursor-pointer"
                        }`}
                        style={{
                          background: tab === t.id ? "#FFFFFF" : "transparent",
                          boxShadow: tab === t.id ? "0 1px 4px rgba(30,41,59,0.1)" : "none",
                          color: isSystemDisabled ? "#94A3B8" : tab === t.id ? t.color : "#94A3B8",
                          fontFamily: MONO,
                          fontSize: "0.62rem",
                          fontWeight: tab === t.id ? 700 : 500,
                          whiteSpace: "nowrap",
                        }}
                      >
                        {t.label}
                        {isSystemDisabled && " (Dev)"}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Actions Bar (Refresh, Hapus/Hapus Terpilih, Download CSV) */}
              <div className="px-5 py-2.5 flex items-center justify-between" style={{ borderBottom: "1px solid #EEF2F7" }}>
                <div className="flex items-center gap-2">
                  {tab === "registrasi" && (
                    <button
                      onClick={handleRefresh}
                      disabled={connectionState !== "connected" || isLoading || isSyncingFlash}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-slate-700 hover:bg-slate-50 active:scale-95 text-[0.62rem] font-semibold shadow-xs transition-all"
                      style={{
                        background: connectionState !== "connected" ? "#F8FAFC" : "#FFFFFF",
                        borderColor: connectionState !== "connected" ? "#E2E8F0" : "#CBD5E1",
                        color: connectionState !== "connected" ? "#94A3B8" : "#334155",
                        opacity: connectionState !== "connected" ? 0.55 : 1,
                        cursor: connectionState !== "connected" ? "not-allowed" : "pointer",
                        fontFamily: MONO,
                      }}
                      title={connectionState !== "connected" ? "Smart Key offline (Hubungkan BLE untuk sinkronisasi Flash RP2040)" : "Sinkronkan slot profil pengguna dengan Flash RP2040"}
                    >
                      <RefreshCw
                        size={12}
                        className={
                          isLoading || isSyncingFlash
                            ? "animate-spin text-emerald-600"
                            : connectionState === "connected"
                            ? "text-slate-500"
                            : "text-slate-400"
                        }
                      />
                      <span>{isSyncingFlash ? "Sync Flash..." : "Sync Flash"}</span>
                    </button>
                  )}

                  <button
                    onClick={handleDeleteLogs}
                    disabled={currentLogs.length === 0}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border active:scale-95 text-[0.62rem] font-bold cursor-pointer transition-all shadow-xs"
                    style={{
                      background: isSomeSelected ? "#DC2626" : "#FEF2F2",
                      borderColor: isSomeSelected ? "#B91C1C" : "#FECACA",
                      color: isSomeSelected ? "#FFFFFF" : "#DC2626",
                      fontFamily: MONO,
                      opacity: currentLogs.length === 0 ? 0.5 : 1,
                      cursor: currentLogs.length === 0 ? "not-allowed" : "pointer",
                    }}
                    title={isSomeSelected ? `Hapus ${selectedIds.length} data terpilih` : "Hapus seluruh log di tab ini"}
                  >
                    <Trash2 size={12} />
                    <span>{isSomeSelected ? `Hapus (${selectedIds.length})` : "Hapus Semua"}</span>
                  </button>

                  {tab === "autentikasi" && isSomeSelected && (
                    <button
                      onClick={handleBatchRenameAuthLogs}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border active:scale-95 text-[0.62rem] font-bold cursor-pointer transition-all shadow-xs"
                      style={{
                        background: "#EFF6FF",
                        borderColor: "#BFDBFE",
                        color: "#2563EB",
                        fontFamily: MONO,
                      }}
                      title={`Ganti nama/label untuk ${selectedIds.length} log terpilih`}
                    >
                      <Pencil size={12} />
                      <span>{`Ganti Nama (${selectedIds.length})`}</span>
                    </button>
                  )}

                  {isSomeSelected && (
                    <button
                      onClick={() => setSelectedIds([])}
                      className="text-[0.58rem] font-semibold text-slate-500 hover:text-slate-700 underline cursor-pointer ml-1"
                      style={{ fontFamily: MONO }}
                    >
                      Batal Pilih
                    </button>
                  )}
                </div>

                {tab !== "sistem" && !(tab === "registrasi" && focusedEntity) && (
                  <div className="flex items-center gap-1.5 flex-wrap justify-end">
                    {tab === "autentikasi" && isDevMode && (
                      <button
                        onClick={() => handleBatchScreenshotAuth(selectedNonBypassAuthLogs)}
                        disabled={selectedNonBypassAuthLogs.length === 0 || isExportingSS}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-all active:scale-95 shadow-xs border"
                        style={{
                          background: selectedNonBypassAuthLogs.length > 0 ? "#ECFDF5" : "#F8FAFC",
                          borderColor: selectedNonBypassAuthLogs.length > 0 ? "#A7F3D0" : "#CBD5E1",
                          color: selectedNonBypassAuthLogs.length > 0 ? "#047857" : "#94A3B8",
                          opacity: selectedNonBypassAuthLogs.length === 0 || isExportingSS ? 0.55 : 1,
                          cursor: selectedNonBypassAuthLogs.length === 0 || isExportingSS ? "not-allowed" : "pointer",
                        }}
                        title={
                          selectedNonBypassAuthLogs.length > 0
                            ? `Ambil screenshot PNG untuk ${selectedNonBypassAuthLogs.length} log terpilih`
                            : "Centang minimal 1 log autentikasi untuk SS Detail"
                        }
                      >
                        <Camera size={12} />
                        <span style={{ fontFamily: MONO, fontSize: "0.62rem", fontWeight: 700 }}>
                          {isExportingSS
                            ? "Merender..."
                            : selectedNonBypassAuthLogs.length > 0
                            ? `SS Detail (${selectedNonBypassAuthLogs.length})`
                            : "SS Detail"}
                        </span>
                      </button>
                    )}

                    {tab === "registrasi" && isDevMode && (
                      <button
                        onClick={handleExtractAllSamples}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-all active:scale-95 cursor-pointer shadow-xs border bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100"
                        title="Ekstrak seluruh sampel register (Sepatu/Sandal) + 2 Slot Penyusup beserta riwayat autentikasinya ke CSV"
                      >
                        <FileSpreadsheet size={12} />
                        <span style={{ fontFamily: MONO, fontSize: "0.62rem", fontWeight: 700 }}>
                          Ekstrak Sampel
                        </span>
                      </button>
                    )}

                    <button
                      onClick={downloadCSV}
                      disabled={currentLogs.length === 0}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-all active:scale-95 cursor-pointer shadow-xs"
                      style={{
                        background: "#F8FAFC",
                        border: "1px solid #CBD5E1",
                        opacity: currentLogs.length === 0 ? 0.5 : 1,
                        cursor: currentLogs.length === 0 ? "not-allowed" : "pointer",
                      }}
                    >
                      <Download size={12} style={{ color: "#475569" }} />
                      <span style={{ color: "#475569", fontFamily: MONO, fontSize: "0.62rem", fontWeight: 700 }}>
                        {isSomeSelected ? `Unduh Terpilih (${selectedIds.length})` : "Unduh CSV"}
                      </span>
                    </button>
                  </div>
                )}
              </div>

              {/* Content Area */}
              <div className="flex-1 overflow-y-auto bg-white">
                <AnimatePresence mode="wait">
                  {/* 1. TAB AUTENTIKASI */}
                  {tab === "autentikasi" && (
                    <table className="w-full text-left" style={{ fontFamily: MONO, borderCollapse: "collapse" }}>
                      <thead className="sticky top-0 z-10" style={{ background: "#FAFAFA", boxShadow: "0 1px 0 #EEF2F7" }}>
                        <tr>
                          <th className="px-3 py-2.5 w-8">
                            <input
                              type="checkbox"
                              checked={isAllSelected}
                              onChange={toggleSelectAll}
                              className="rounded cursor-pointer accent-blue-600 w-3.5 h-3.5"
                              title={isAllSelected ? "Batal pilih semua" : "Pilih semua"}
                            />
                          </th>
                          {["No", "Waktu", "User ID", "Skor", "Status", "Aksi"].map((h) => (
                            <th key={h} className="px-3 py-2.5" style={{ color: "#94A3B8", fontSize: "0.58rem", fontWeight: 600, textTransform: "uppercase" }}>
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {authLogs.map((r, i) => {
                          const isChecked = selectedIds.includes(r.id);
                          const isBypass = (r.userId && (r.userId.toLowerCase().includes("bypass") || r.userId === "PIN_BYPASS")) || r.status === "BYPASS";
                          return (
                            <tr
                              key={r.id || i}
                              className={`transition-colors ${isChecked ? "bg-blue-50/60" : "hover:bg-slate-50"}`}
                              style={{ borderBottom: "1px solid #F8FAFC" }}
                            >
                              <td className="px-3 py-2.5 w-8">
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={() => toggleSelect(r.id)}
                                  className="rounded cursor-pointer accent-blue-600 w-3.5 h-3.5"
                                />
                              </td>
                              <td className="px-3 py-2.5" style={{ color: "#94A3B8", fontSize: "0.62rem" }}>
                                {(i + 1).toString().padStart(2, "0")}
                              </td>
                              <td className="px-3 py-2.5">
                                {renderTimestamp(r.timestamp)}
                              </td>
                              <td className="px-3 py-2.5" style={{ color: "#1E293B", fontSize: "0.62rem", fontWeight: 600 }}>
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate max-w-[130px]">{r.userId}</span>
                                  <button
                                    type="button"
                                    onClick={() => handleRenameAuthLog(r)}
                                    className="p-1 rounded text-slate-400 hover:text-blue-600 hover:bg-blue-50 active:scale-95 transition-all cursor-pointer"
                                    title="Ganti nama/label User ID sesi ini"
                                  >
                                    <Pencil size={11} />
                                  </button>
                                </div>
                              </td>
                              <td className="px-3 py-2.5" style={{ color: "#2563EB", fontSize: "0.62rem", fontWeight: 700 }}>
                                {r.score !== undefined && r.score !== null ? (String(r.score).endsWith("%") ? r.score : `${r.score}%`) : "—"}
                              </td>
                              <td className="px-3 py-2.5">
                                <span
                                  className="px-2 py-0.5 rounded-md text-[0.58rem] font-bold inline-block"
                                  style={{
                                    background: r.status === "SUCCESS" ? "#F0FDF4" : r.status === "BYPASS" ? "#EFF6FF" : "#FEF2F2",
                                    color: r.status === "SUCCESS" ? "#16A34A" : r.status === "BYPASS" ? "#2563EB" : "#DC2626",
                                    border: `1px solid ${r.status === "SUCCESS" ? "#BBF7D0" : r.status === "BYPASS" ? "#BFDBFE" : "#FECACA"}`,
                                  }}
                                >
                                  {r.status}
                                </span>
                              </td>
                              <td className="px-3 py-2.5">
                                {isBypass ? (
                                  <span className="text-[0.62rem] text-slate-400 font-mono italic px-2">
                                    —
                                  </span>
                                ) : (
                                  <button
                                    onClick={() => isDevMode && openDetail(r, "autentikasi")}
                                    disabled={!isDevMode}
                                    title={!isDevMode ? "Mode Pengembang Diperlukan untuk Membuka Rincian Biometrik" : "Buka Rincian Biometrik"}
                                    className={`px-2.5 py-1 rounded-lg flex items-center gap-1 text-[0.58rem] font-bold border transition-all ${
                                      isDevMode
                                        ? "text-blue-600 bg-blue-50 hover:bg-blue-100 border-blue-200 active:scale-95 cursor-pointer"
                                        : "text-slate-400 bg-slate-100 border-slate-200 opacity-40 cursor-not-allowed"
                                    }`}
                                  >
                                    <Eye size={11} />
                                    <span>Detail</span>
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                        {authLogs.length === 0 && (
                          <tr>
                            <td colSpan={7} className="px-4 py-8 text-center" style={{ color: "#94A3B8", fontSize: "0.65rem" }}>
                              Belum ada riwayat autentikasi di database SQLite.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  )}

                  {/* 2. TAB REGISTRASI (Satu Tampilan Tunggal Terpadu dengan Flash Hardware + Mode Admin) */}
                  {tab === "registrasi" && (
                    focusedEntity && isDevMode ? (
                      <div className="flex flex-col p-4 gap-3">
                        {/* Top Bar Sub-View Riwayat Autentikasi per Nama */}
                        <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex flex-col gap-2.5">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="flex items-center gap-2 min-w-0">
                              <button
                                onClick={() => {
                                  setFocusedEntity(null);
                                  setEntitySelectedIds([]);
                                }}
                                className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 flex items-center gap-1 text-[0.62rem] font-bold cursor-pointer active:scale-95"
                                style={{ fontFamily: MONO }}
                              >
                                <ArrowLeft size={12} />
                                <span>Kembali</span>
                              </button>
                              <span
                                className="px-2 py-0.5 rounded text-[0.58rem] font-bold"
                                style={{
                                  background: focusedEntity.kind === "slot" ? "#EFF6FF" : "#FEF3C7",
                                  color: focusedEntity.kind === "slot" ? "#2563EB" : "#B45309",
                                  fontFamily: MONO,
                                }}
                              >
                                {focusedEntity.kind === "slot" ? `SLOT 0${focusedEntity.id + 1}` : `PENYUSUP 0${focusedEntity.id}`}
                              </span>
                              <p className="truncate font-bold text-slate-900" style={{ fontFamily: SANS, fontSize: "0.88rem" }}>
                                {focusedEntity.name}
                              </p>
                              <span
                                className="px-1.5 py-0.5 rounded text-[0.55rem] font-bold bg-slate-200/70 text-slate-700"
                                style={{ fontFamily: MONO }}
                              >
                                {detectSampleTypeLabel(focusedEntity.name)}
                              </span>
                            </div>
                            <span style={{ color: "#64748B", fontFamily: MONO, fontSize: "0.6rem" }}>
                              {focusedAuthLogs.length} Riwayat Autentikasi
                            </span>
                          </div>

                          <div className="flex items-center gap-2 flex-wrap">
                            {focusedEntity.kind === "slot" && focusedEntity.regLog && (
                              <button
                                onClick={() => openDetail(focusedEntity.regLog!, "registrasi")}
                                className="px-2.5 py-1.5 rounded-lg text-[0.6rem] font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 flex items-center gap-1 cursor-pointer active:scale-95"
                                style={{ fontFamily: MONO }}
                              >
                                <Eye size={11} />
                                <span>Detail Reg</span>
                              </button>
                            )}
                            {focusedEntity.kind === "intruder" && (
                              <button
                                onClick={() => {
                                  const slotObj = intruderSlots.find((s) => s.id === focusedEntity.id);
                                  if (slotObj) handleOpenAssignPicker(slotObj);
                                }}
                                className="px-2.5 py-1.5 rounded-lg text-[0.6rem] font-bold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 flex items-center gap-1 cursor-pointer active:scale-95"
                                style={{ fontFamily: MONO }}
                              >
                                <Plus size={11} />
                                <span>Ambil Log Auth</span>
                              </button>
                            )}
                            <button
                              onClick={handleExtractFocusedEntity}
                              className="px-2.5 py-1.5 rounded-lg text-[0.6rem] font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 flex items-center gap-1 cursor-pointer active:scale-95"
                              style={{ fontFamily: MONO }}
                            >
                              <FileSpreadsheet size={11} />
                              <span>{entitySelectedIds.length > 0 ? `Ekstrak CSV (${entitySelectedIds.length})` : "Ekstrak CSV"}</span>
                            </button>
                            <button
                              onClick={() => {
                                const targets = entitySelectedIds.length > 0
                                  ? focusedAuthLogs.filter((r) => entitySelectedIds.includes(r.id))
                                  : focusedAuthLogs;
                                handleBatchScreenshotAuth(targets);
                              }}
                              disabled={focusedAuthLogs.length === 0 || isExportingSS}
                              className="px-2.5 py-1.5 rounded-lg text-[0.6rem] font-bold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 flex items-center gap-1 cursor-pointer active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed"
                              style={{ fontFamily: MONO }}
                            >
                              <Camera size={11} />
                              <span>
                                {isExportingSS
                                  ? "Merender..."
                                  : entitySelectedIds.length > 0
                                  ? `SS Terpilih (${entitySelectedIds.length})`
                                  : `SS Semua (${focusedAuthLogs.length})`}
                              </span>
                            </button>
                          </div>
                        </div>

                        {/* Tabel Riwayat Autentikasi untuk Nama Terpilih */}
                        <div className="rounded-xl border border-slate-200 overflow-hidden bg-white">
                          <table className="w-full text-left" style={{ fontFamily: MONO, borderCollapse: "collapse" }}>
                            <thead style={{ background: "#F8FAFC", borderBottom: "1px solid #E2E8F0" }}>
                              <tr>
                                <th className="px-3 py-2 w-8">
                                  <input
                                    type="checkbox"
                                    checked={focusedAllSelected}
                                    onChange={toggleEntitySelectAll}
                                    className="rounded cursor-pointer accent-blue-600 w-3.5 h-3.5"
                                    title={focusedAllSelected ? "Batal pilih semua" : "Pilih semua"}
                                  />
                                </th>
                                {["#", "Waktu", "Label", "Skor", "Status", "Aksi"].map((h) => (
                                  <th key={h} className="px-2.5 py-2 text-[0.55rem] font-semibold text-slate-500 uppercase">
                                    {h}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {focusedAuthLogs.map((r, idx) => {
                                const checked = entitySelectedIds.includes(r.id);
                                return (
                                  <tr
                                    key={r.id || idx}
                                    className={`transition-colors ${checked ? "bg-emerald-50/50" : "hover:bg-slate-50"}`}
                                    style={{ borderBottom: "1px solid #F1F5F9" }}
                                  >
                                    <td className="px-3 py-2 w-8">
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={() => toggleEntitySelect(r.id)}
                                        className="rounded cursor-pointer accent-emerald-600 w-3.5 h-3.5"
                                      />
                                    </td>
                                    <td className="px-2.5 py-2 text-[0.6rem] text-slate-400">
                                      {(idx + 1).toString().padStart(2, "0")}
                                    </td>
                                    <td className="px-2.5 py-2">{renderTimestamp(r.timestamp)}</td>
                                    <td className="px-2.5 py-2 text-[0.6rem] font-semibold text-slate-800 max-w-[110px] truncate">
                                      {r.userId}
                                    </td>
                                    <td className="px-2.5 py-2 text-[0.62rem] font-bold text-blue-600">
                                      {r.score !== undefined && r.score !== null ? (String(r.score).endsWith("%") ? r.score : `${r.score}%`) : "—"}
                                    </td>
                                    <td className="px-2.5 py-2">
                                      <span
                                        className="px-1.5 py-0.5 rounded text-[0.55rem] font-bold"
                                        style={{
                                          background: r.status === "SUCCESS" ? "#F0FDF4" : "#FEF2F2",
                                          color: r.status === "SUCCESS" ? "#16A34A" : "#DC2626",
                                          border: `1px solid ${r.status === "SUCCESS" ? "#BBF7D0" : "#FECACA"}`,
                                        }}
                                      >
                                        {r.status}
                                      </span>
                                    </td>
                                    <td className="px-2.5 py-2">
                                      <button
                                        onClick={() => openDetail(r, "autentikasi")}
                                        className="px-2 py-1 rounded-lg flex items-center gap-1 text-[0.58rem] font-bold text-blue-600 bg-blue-50 hover:bg-blue-100 border border-blue-200 cursor-pointer active:scale-95"
                                      >
                                        <Eye size={11} />
                                        <span>Detail</span>
                                      </button>
                                    </td>
                                  </tr>
                                );
                              })}
                              {focusedAuthLogs.length === 0 && (
                                <tr>
                                  <td colSpan={7} className="px-4 py-8 text-center text-slate-400 text-[0.65rem]">
                                    {focusedEntity.kind === "intruder"
                                      ? `Belum ada riwayat autentikasi untuk "${focusedEntity.name}". Gunakan "+ Ambil Log Auth" untuk menautkan log uji.`
                                      : `Belum ada riwayat autentikasi yang cocok dengan nama "${focusedEntity.name}".`}
                                  </td>
                                </tr>
                              )}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    ) : (
                    <div className="flex flex-col p-4 gap-3">
                      {/* Header Status Memori Flash Hardware RP2040 */}
                      <div className="flex items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-200">
                        <div className="flex items-center gap-2.5">
                          <div className="w-8 h-8 rounded-lg flex items-center justify-center bg-blue-100 text-blue-700 border border-blue-200">
                            <HardDrive size={16} />
                          </div>
                          <div>
                            <div className="flex items-center gap-2">
                              <p style={{ color: "#1E293B", fontFamily: SANS, fontWeight: 700, fontSize: "0.82rem" }}>
                                Status Memori Flash RP2040 (Non-Volatile)
                              </p>
                              <span
                                className="px-2 py-0.5 rounded-full text-[0.55rem] font-bold"
                                style={{
                                  background: connectionState === "connected" ? "#F0FDF4" : "#F1F5F9",
                                  color: connectionState === "connected" ? "#16A34A" : "#64748B",
                                  border: `1px solid ${connectionState === "connected" ? "#BBF7D0" : "#CBD5E1"}`,
                                  fontFamily: MONO,
                                }}
                              >
                                {connectionState === "connected"
                                  ? isSyncingFlash
                                    ? "● Membaca Flash..."
                                    : "● Terhubung & Sinkron"
                                  : "○ Offline (Data Lokal)"}
                              </span>
                            </div>
                            <p style={{ color: "#64748B", fontFamily: MONO, fontSize: "0.6rem" }}>
                              Kapasitas 6 Slot Pengguna · Tersimpan permanen di chip flash internal
                            </p>
                          </div>
                        </div>
                      </div>

                      {/* 6 Slot Pengguna Terpadu */}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {[0, 1, 2, 3, 4, 5].map((slotIdx) => {
                          const profile = userProfiles.find((p) => p.slot === slotIdx);
                          const matchingLog = regLogs.find((r) => r.slotUser.includes(`Slot ${slotIdx + 1}`));
                          const isFilled = Boolean(profile || matchingLog);
                          const userName = profile?.name || (matchingLog?.slotUser.match(/\((.*?)\)/)?.[1] ?? `User ${slotIdx + 1}`);
                          const regTime = matchingLog?.timestamp || profile?.registeredAt || "-";
                          const totalJendela = matchingLog?.totalJendela ?? 5;
                          const statusAkhir = matchingLog?.statusAkhir ?? "SUCCESS";
                          const matchedAuths = isFilled ? matchAuthLogsForName(userName, authLogs) : [];

                          const logToView: RegLogRecord = matchingLog || {
                            id: `flash_slot_${slotIdx}`,
                            timestamp: regTime,
                            slotUser: `Slot ${slotIdx + 1} (${userName})`,
                            totalJendela: 5,
                            statusAkhir: "SUCCESS",
                            message: `Profil Flash Hardware Aktif (${userName})`,
                            details: "",
                          };

                          return (
                            <div
                              key={slotIdx}
                              className="rounded-2xl border p-4 flex flex-col justify-between transition-all"
                              style={{
                                background: isFilled ? "#FFFFFF" : "#F8FAFC",
                                borderColor: isFilled ? "#86EFAC" : "#E2E8F0",
                                boxShadow: isFilled ? "0 2px 8px rgba(34,197,94,0.06)" : "none",
                              }}
                            >
                              <div>
                                <div className="flex items-center justify-between mb-2">
                                  <div className="flex items-center gap-1.5">
                                    <span
                                      className="px-2 py-0.5 rounded text-[0.6rem] font-bold"
                                      style={{
                                        background: isFilled ? "#EFF6FF" : "#F1F5F9",
                                        color: isFilled ? "#2563EB" : "#64748B",
                                        fontFamily: MONO,
                                      }}
                                    >
                                      SLOT 0{slotIdx + 1}
                                    </span>
                                    {isDevMode && isFilled && (
                                      <span
                                        className="px-2 py-0.5 rounded text-[0.55rem] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200"
                                        style={{ fontFamily: MONO }}
                                      >
                                        Auth: {matchedAuths.length}
                                      </span>
                                    )}
                                  </div>
                                  <span
                                    className="px-2 py-0.5 rounded-full text-[0.55rem] font-bold"
                                    style={{
                                      background: isFilled ? "#DCFCE7" : "#F1F5F9",
                                      color: isFilled ? "#15803D" : "#64748B",
                                      border: `1px solid ${isFilled ? "#BBF7D0" : "#E2E8F0"}`,
                                      fontFamily: MONO,
                                    }}
                                  >
                                    {isFilled ? "TERDAFTAR (FLASH KVSTORE)" : "KOSONG / TERSEDIA"}
                                  </span>
                                </div>

                                <div className="my-1.5 flex items-center justify-between">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    {isDevMode && isFilled ? (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEntitySelectedIds([]);
                                          setFocusedEntity({ kind: "slot", id: slotIdx, name: userName, regLog: logToView });
                                        }}
                                        className="truncate text-left hover:text-blue-700 hover:underline cursor-pointer"
                                        style={{
                                          color: "#0F172A",
                                          fontFamily: SANS,
                                          fontWeight: 700,
                                          fontSize: "0.95rem",
                                        }}
                                        title={`Lihat ${matchedAuths.length} riwayat autentikasi untuk ${userName}`}
                                      >
                                        {userName}
                                      </button>
                                    ) : (
                                      <p
                                        className="truncate"
                                        style={{
                                          color: isFilled ? "#0F172A" : "#94A3B8",
                                          fontFamily: SANS,
                                          fontWeight: 700,
                                          fontSize: "0.95rem",
                                        }}
                                      >
                                        {isFilled ? userName : "— Slot Belum Terisi —"}
                                      </p>
                                    )}
                                    {isFilled && (
                                      <button
                                        onClick={() => handleRenameSlotDirect(slotIdx, userName)}
                                        className="p-1 rounded-md text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition-all cursor-pointer active:scale-90"
                                        title={`Ganti nama Slot 0${slotIdx + 1}`}
                                      >
                                        <Pencil size={13} />
                                      </button>
                                    )}
                                  </div>
                                </div>
                                <p style={{ color: "#64748B", fontFamily: MONO, fontSize: "0.6rem", marginTop: 2 }}>
                                  {isFilled
                                    ? isDevMode
                                      ? `Klik nama untuk lihat ${matchedAuths.length} riwayat autentikasi (${detectSampleTypeLabel(userName)})`
                                      : `Model GHMM Biometrik Aktif di Chip RP2040`
                                    : "Siap digunakan untuk pendaftaran pengguna baru"}
                                </p>

                                {isFilled ? (
                                  <div className="grid grid-cols-3 gap-2 mt-3 pt-2.5 border-t border-slate-100 text-center">
                                    <div className="p-1.5 rounded-lg bg-slate-50 border border-slate-100">
                                      <p style={{ color: "#94A3B8", fontFamily: MONO, fontSize: "0.52rem", textTransform: "uppercase" }}>Waktu</p>
                                      <div className="mt-0.5 flex justify-center">{renderTimestamp(regTime)}</div>
                                    </div>
                                    <div className="p-1.5 rounded-lg bg-slate-50 border border-slate-100">
                                      <p style={{ color: "#94A3B8", fontFamily: MONO, fontSize: "0.52rem", textTransform: "uppercase" }}>Langkah</p>
                                      <p style={{ color: "#16A34A", fontFamily: MONO, fontSize: "0.65rem", fontWeight: 700, marginTop: 1 }}>{Math.min(totalJendela, 5)}/5</p>
                                    </div>
                                    <div className="p-1.5 rounded-lg bg-slate-50 border border-slate-100">
                                      <p style={{ color: "#94A3B8", fontFamily: MONO, fontSize: "0.52rem", textTransform: "uppercase" }}>Status</p>
                                      <p style={{ color: "#16A34A", fontFamily: MONO, fontSize: "0.65rem", fontWeight: 700, marginTop: 1 }}>{statusAkhir}</p>
                                    </div>
                                  </div>
                                ) : (
                                  <div className="p-3 mt-3 rounded-lg bg-slate-50/70 border border-dashed border-slate-200 text-center">
                                    <p style={{ color: "#94A3B8", fontFamily: MONO, fontSize: "0.62rem" }}>
                                      Slot ini kosong · Gunakan tombol "Mulai Registrasi" untuk merekam ke slot ini
                                    </p>
                                  </div>
                                )}
                              </div>

                              {/* Aksi Bar: Detail, Auth, Rename & Hapus */}
                              {isFilled && (
                                <div className="mt-3.5 pt-2.5 border-t border-slate-100 flex items-center justify-between gap-1.5 flex-wrap">
                                  <button
                                    onClick={() => isDevMode && openDetail(logToView, "registrasi")}
                                    disabled={!isDevMode}
                                    title={!isDevMode ? "Mode Pengembang Diperlukan untuk Membuka Rincian Biometrik" : "Buka Rincian Biometrik"}
                                    className={`flex-1 py-1.5 px-2.5 rounded-xl flex items-center justify-center gap-1 text-[0.62rem] font-bold border transition-all shadow-2xs ${
                                      isDevMode
                                        ? "text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border-emerald-200 active:scale-95 cursor-pointer"
                                        : "text-slate-400 bg-slate-100 border-slate-200 opacity-40 cursor-not-allowed"
                                    }`}
                                    style={{ fontFamily: MONO }}
                                  >
                                    <Eye size={12} />
                                    <span>Rincian</span>
                                  </button>

                                  {isDevMode && (
                                    <button
                                      onClick={() => {
                                        setEntitySelectedIds([]);
                                        setFocusedEntity({ kind: "slot", id: slotIdx, name: userName, regLog: logToView });
                                      }}
                                      className="py-1.5 px-2.5 rounded-xl flex items-center justify-center gap-1 text-[0.62rem] font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 transition-all active:scale-95 cursor-pointer shadow-2xs"
                                      style={{ fontFamily: MONO }}
                                      title={`Lihat & SS riwayat autentikasi untuk ${userName}`}
                                    >
                                      <span>Auth ({matchedAuths.length})</span>
                                    </button>
                                  )}

                                  <button
                                    onClick={() => handleRenameSlotDirect(slotIdx, userName)}
                                    className="py-1.5 px-2.5 rounded-xl flex items-center justify-center gap-1 text-[0.62rem] font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 transition-all active:scale-95 cursor-pointer shadow-2xs"
                                    style={{ fontFamily: MONO }}
                                    title={`Ganti nama Slot 0${slotIdx + 1} (${userName})`}
                                  >
                                    <Pencil size={12} />
                                    <span>Rename</span>
                                  </button>

                                  <button
                                    onClick={() => handleDeleteSlotDirect(slotIdx, userName)}
                                    className="py-1.5 px-2.5 rounded-xl flex items-center justify-center gap-1 text-[0.62rem] font-bold text-red-600 bg-red-50 hover:bg-red-100 border border-red-200 transition-all active:scale-95 cursor-pointer shadow-2xs"
                                    style={{ fontFamily: MONO }}
                                    title={`Hapus Slot 0${slotIdx + 1} (${userName}) dari Flash RP2040`}
                                  >
                                    <Trash2 size={12} />
                                    <span>Hapus</span>
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      {/* 2 Slot Tambahan Penyusup (Khusus Mode Admin · Lokal SQLite) */}
                      {isDevMode && (
                        <div className="mt-2 pt-3 border-t border-slate-200 flex flex-col gap-2.5">
                          <div className="flex items-center justify-between p-3 rounded-xl bg-amber-50/70 border border-amber-200">
                            <div className="flex items-center gap-2.5">
                              <div className="w-8 h-8 rounded-lg flex items-center justify-center bg-amber-100 text-amber-700 border border-amber-300">
                                <UserX size={16} />
                              </div>
                              <div>
                                <p style={{ color: "#78350F", fontFamily: SANS, fontWeight: 700, fontSize: "0.8rem" }}>
                                  Slot Uji Penyusup (2 Slot · Mode Admin)
                                </p>
                                <p style={{ color: "#92400E", fontFamily: MONO, fontSize: "0.58rem" }}>
                                  Hanya disimpan di SQLite lokal aplikasi · Tidak masuk ke Flash RP2040
                                </p>
                              </div>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            {intruderSlots.map((slot) => {
                              const matchedAuths = matchAuthLogsForName(slot.name, authLogs);
                              return (
                                <div
                                  key={slot.id}
                                  className="rounded-2xl border border-amber-200 bg-white p-4 flex flex-col justify-between shadow-2xs"
                                >
                                  <div>
                                    <div className="flex items-center justify-between mb-2">
                                      <div className="flex items-center gap-1.5">
                                        <span
                                          className="px-2 py-0.5 rounded text-[0.6rem] font-bold bg-amber-100 text-amber-800"
                                          style={{ fontFamily: MONO }}
                                        >
                                          PENYUSUP 0{slot.id}
                                        </span>
                                        <span
                                          className="px-2 py-0.5 rounded text-[0.55rem] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200"
                                          style={{ fontFamily: MONO }}
                                        >
                                          Auth: {matchedAuths.length}
                                        </span>
                                      </div>
                                      <span
                                        className="px-2 py-0.5 rounded-full text-[0.52rem] font-bold bg-slate-100 text-slate-600 border border-slate-200"
                                        style={{ fontFamily: MONO }}
                                      >
                                        LOKAL SQLITE
                                      </span>
                                    </div>

                                    <div className="my-1.5 flex items-center gap-1.5 min-w-0">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEntitySelectedIds([]);
                                          setFocusedEntity({ kind: "intruder", id: slot.id, name: slot.name });
                                        }}
                                        className="truncate text-left hover:text-amber-700 hover:underline cursor-pointer"
                                        style={{ color: "#0F172A", fontFamily: SANS, fontWeight: 700, fontSize: "0.95rem" }}
                                        title={`Lihat ${matchedAuths.length} riwayat autentikasi untuk ${slot.name}`}
                                      >
                                        {slot.name}
                                      </button>
                                      <button
                                        onClick={() => handleRenameIntruderSlot(slot)}
                                        className="p-1 rounded-md text-slate-400 hover:text-amber-700 hover:bg-amber-50 transition-all cursor-pointer active:scale-90"
                                        title={`Ganti nama Penyusup 0${slot.id}`}
                                      >
                                        <Pencil size={13} />
                                      </button>
                                    </div>
                                    <p style={{ color: "#64748B", fontFamily: MONO, fontSize: "0.58rem" }}>
                                      Klik nama atau "Riwayat Auth" untuk melihat, ekstrak CSV, & SS detail
                                    </p>
                                  </div>

                                  <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center gap-2">
                                    <button
                                      onClick={() => {
                                        setEntitySelectedIds([]);
                                        setFocusedEntity({ kind: "intruder", id: slot.id, name: slot.name });
                                      }}
                                      className="flex-1 py-1.5 px-2.5 rounded-xl flex items-center justify-center gap-1 text-[0.62rem] font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 transition-all active:scale-95 cursor-pointer"
                                      style={{ fontFamily: MONO }}
                                    >
                                      <Eye size={12} />
                                      <span>Riwayat Auth ({matchedAuths.length})</span>
                                    </button>
                                    <button
                                      onClick={() => handleOpenAssignPicker(slot)}
                                      className="py-1.5 px-2.5 rounded-xl flex items-center justify-center gap-1 text-[0.62rem] font-bold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 transition-all active:scale-95 cursor-pointer"
                                      style={{ fontFamily: MONO }}
                                      title="Pilih log autentikasi dari riwayat untuk ditautkan ke slot penyusup ini"
                                    >
                                      <Plus size={12} />
                                      <span>Ambil Log</span>
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                    )
                  )}

                  {/* 3. TAB SISTEM */}
                  {tab === "sistem" && (
                    <table className="w-full text-left" style={{ fontFamily: MONO, borderCollapse: "collapse" }}>
                      <thead className="sticky top-0 z-10" style={{ background: "#FAFAFA", boxShadow: "0 1px 0 #EEF2F7" }}>
                        <tr>
                          <th className="px-3 py-2.5 w-8">
                            <input
                              type="checkbox"
                              checked={isAllSelected}
                              onChange={toggleSelectAll}
                              className="rounded cursor-pointer accent-blue-600 w-3.5 h-3.5"
                              title={isAllSelected ? "Batal pilih semua" : "Pilih semua"}
                            />
                          </th>
                          {["No", "Waktu", "Status", "Pesan"].map((h) => (
                            <th key={h} className="px-4 py-2.5" style={{ color: "#94A3B8", fontSize: "0.58rem", fontWeight: 600, textTransform: "uppercase" }}>
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {systemLogs.map((r, i) => {
                          const isChecked = selectedIds.includes(r.id);
                          return (
                            <tr
                              key={r.id || i}
                              className={`transition-colors ${isChecked ? "bg-blue-50/60" : "hover:bg-slate-50"}`}
                              style={{ borderBottom: "1px solid #F8FAFC" }}
                            >
                              <td className="px-3 py-2.5 w-8">
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={() => toggleSelect(r.id)}
                                  className="rounded cursor-pointer accent-blue-600 w-3.5 h-3.5"
                                />
                              </td>
                              <td className="px-4 py-2.5" style={{ color: "#94A3B8", fontSize: "0.62rem" }}>
                                {(i + 1).toString().padStart(2, "0")}
                              </td>
                              <td className="px-4 py-2.5">
                                {renderTimestamp(r.timestamp)}
                              </td>
                              <td className="px-4 py-2.5">
                                <span
                                  className="px-2 py-0.5 rounded-md text-[0.58rem] font-bold inline-block"
                                  style={{
                                    background: (r.status === "Success" || r.status === "Info") ? "#F0FDF4" : "#FEF2F2",
                                    color: (r.status === "Success" || r.status === "Info") ? "#16A34A" : "#DC2626",
                                    border: `1px solid ${(r.status === "Success" || r.status === "Info") ? "#BBF7D0" : "#FECACA"}`,
                                  }}
                                >
                                  {r.status}
                                </span>
                              </td>
                              <td className="px-4 py-2.5" style={{ color: "#1E293B", fontSize: "0.62rem" }}>
                                {r.message}
                              </td>
                            </tr>
                          );
                        })}
                        {systemLogs.length === 0 && (
                          <tr>
                            <td colSpan={5} className="px-4 py-8 text-center" style={{ color: "#94A3B8", fontSize: "0.65rem" }}>
                              Belum ada riwayat sistem di database SQLite.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  )}
                </AnimatePresence>
              </div>

              {/* Bottom safe area */}
              <div className="h-5 shrink-0" />
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* Picker Menautkan Log Autentikasi ke Slot Penyusup */}
      {assignPickerIntruder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs"
            onClick={() => setAssignPickerIntruder(null)}
          />
          <div className="relative z-10 w-full max-w-lg max-h-[80dvh] bg-white rounded-2xl border border-slate-200 shadow-2xl flex flex-col overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between bg-amber-50/70">
              <div>
                <p className="font-bold text-slate-900 text-sm" style={{ fontFamily: SANS }}>
                  Tautkan Log Autentikasi ke "{assignPickerIntruder.name}"
                </p>
                <p className="text-[0.6rem] text-amber-800" style={{ fontFamily: MONO }}>
                  Centang percobaan uji penyusup dari riwayat autentikasi
                </p>
              </div>
              <button
                onClick={() => setAssignPickerIntruder(null)}
                className="w-7 h-7 rounded-full flex items-center justify-center bg-white border border-slate-200 text-slate-500 cursor-pointer"
              >
                <X size={14} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
              {authLogs.filter((r) => !isBypassAuthRecord(r)).map((r) => {
                const checked = assignSelectedIds.includes(r.id);
                return (
                  <label
                    key={r.id}
                    className={`px-4 py-2.5 flex items-center justify-between gap-3 cursor-pointer ${
                      checked ? "bg-amber-50/60" : "hover:bg-slate-50"
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setAssignSelectedIds((prev) =>
                            prev.includes(r.id) ? prev.filter((x) => x !== r.id) : [...prev, r.id]
                          )
                        }
                        className="rounded accent-amber-600 w-3.5 h-3.5 shrink-0"
                      />
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-800 truncate" style={{ fontFamily: SANS }}>
                          {r.userId}
                        </p>
                        <p className="text-[0.58rem] text-slate-400" style={{ fontFamily: MONO }}>
                          {r.timestamp}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0" style={{ fontFamily: MONO }}>
                      <span className="text-xs font-bold text-blue-600">
                        {String(r.score ?? "—").endsWith("%") ? r.score : `${r.score}%`}
                      </span>
                      <span
                        className="px-1.5 py-0.5 rounded text-[0.55rem] font-bold"
                        style={{
                          background: r.status === "SUCCESS" ? "#F0FDF4" : "#FEF2F2",
                          color: r.status === "SUCCESS" ? "#16A34A" : "#DC2626",
                        }}
                      >
                        {r.status}
                      </span>
                    </div>
                  </label>
                );
              })}
              {authLogs.filter((r) => !isBypassAuthRecord(r)).length === 0 && (
                <p className="p-6 text-center text-xs text-slate-400" style={{ fontFamily: MONO }}>
                  Belum ada log autentikasi yang dapat ditautkan.
                </p>
              )}
            </div>

            <div className="px-4 py-3 border-t border-slate-100 bg-slate-50 flex items-center justify-end gap-2">
              <button
                onClick={() => setAssignPickerIntruder(null)}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-600 bg-white border border-slate-200 cursor-pointer"
                style={{ fontFamily: MONO }}
              >
                Batal
              </button>
              <button
                onClick={handleConfirmAssignToIntruder}
                disabled={assignSelectedIds.length === 0}
                className="px-3.5 py-1.5 rounded-lg text-xs font-bold text-white bg-amber-600 hover:bg-amber-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                style={{ fontFamily: MONO }}
              >
                Tautkan ({assignSelectedIds.length})
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Detail Rincian Sesi */}
      <LogDetailModal
        open={detailModalOpen}
        onClose={() => {
          setDetailModalOpen(false);
          loadLogsFromSQLite();
        }}
        record={selectedRecord}
        type={selectedType}
      />
    </>
  );
}
