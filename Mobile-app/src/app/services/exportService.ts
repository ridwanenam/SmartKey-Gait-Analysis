import { Capacitor } from "@capacitor/core";
import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { dialogService } from "../context/CustomDialogContext";

interface ExportOptions {
  filename: string;
  data: string;
  encoding?: Encoding;
  shareText: string;
  dialogTitle: string;
  itemLabel: string;
  webDownloadUrl: () => { url: string; revoke: boolean };
}

export class ExportService {
  /**
   * Menulis file ke penyimpanan Android dengan fallback otomatis dari Directory.Documents
   * ke penyimpanan privat aplikasi (Cache/Data) agar tidak gagal EACCES akibat Scoped Storage.
   */
  private static async writeNativeWithFallback(
    filename: string,
    data: string,
    encoding?: Encoding
  ): Promise<{ uri: string; inPublicDocuments: boolean }> {
    let hasPublicStorageAccess = false;
    try {
      const perm = await Filesystem.checkPermissions();
      if (perm.publicStorage === "granted") {
        hasPublicStorageAccess = true;
      } else {
        const req = await Filesystem.requestPermissions();
        hasPublicStorageAccess = req.publicStorage === "granted";
      }
    } catch {
      // Pada Android 11+ (API 30+), check/request publicStorage bisa tidak relevan;
      // tetap coba tulis dan gunakan fallback bila ditolak oleh Scoped Storage.
      hasPublicStorageAccess = true;
    }

    if (hasPublicStorageAccess) {
      try {
        const res = await Filesystem.writeFile({
          path: filename,
          data,
          directory: Directory.Documents,
          ...(encoding ? { encoding } : {}),
          recursive: true,
        });
        return { uri: res.uri, inPublicDocuments: true };
      } catch (err) {
        console.warn("[ExportService] Directory.Documents gagal, fallback ke Cache:", err);
      }
    }

    // Fallback aman tanpa butuh izin Scoped Storage; kompatibel dengan FileProvider Share
    const fallbackDirs = [Directory.Cache, Directory.Data];
    let lastError: unknown = null;
    for (const dir of fallbackDirs) {
      try {
        const res = await Filesystem.writeFile({
          path: filename,
          data,
          directory: dir,
          ...(encoding ? { encoding } : {}),
          recursive: true,
        });
        return { uri: res.uri, inPublicDocuments: false };
      } catch (err) {
        lastError = err;
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  /**
   * Menangani ekspor file secara seragam untuk platform native Android maupun Browser Web.
   */
  private static async exportFile(opts: ExportOptions): Promise<boolean> {
    const { filename, data, encoding, shareText, dialogTitle, itemLabel, webDownloadUrl } = opts;

    try {
      if (Capacitor.isNativePlatform()) {
        const { uri, inPublicDocuments } = await this.writeNativeWithFallback(filename, data, encoding);

        try {
          const canShareRes = await Share.canShare();
          if (canShareRes.value) {
            await Share.share({
              title: filename,
              text: shareText,
              url: uri,
              dialogTitle,
            });
            dialogService.toast.success(`${itemLabel} siap dibagikan`, { description: filename });
          } else {
            dialogService.toast.success(
              inPublicDocuments ? `${itemLabel} tersimpan di Dokumen` : `${itemLabel} tersimpan di penyimpanan aplikasi`,
              { description: filename }
            );
          }
        } catch {
          dialogService.toast.success(
            inPublicDocuments ? `${itemLabel} tersimpan di Dokumen` : `${itemLabel} siap di penyimpanan lokal`,
            { description: filename }
          );
        }

        return true;
      } else {
        const { url, revoke } = webDownloadUrl();
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        a.click();
        if (revoke) {
          URL.revokeObjectURL(url);
        }
        dialogService.toast.success(`${itemLabel} berhasil diunduh`, { description: filename });
        return true;
      }
    } catch (err) {
      console.error(`Gagal mengekspor ${itemLabel}:`, err);
      dialogService.toast.error(`Gagal menyimpan ${itemLabel}`, {
        description: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  public static async exportCSV(filename: string, csvContent: string): Promise<boolean> {
    return this.exportFile({
      filename,
      data: csvContent,
      encoding: Encoding.UTF8,
      shareText: `Export Data Gait Security: ${filename}`,
      dialogTitle: "Simpan atau Bagikan CSV",
      itemLabel: "File CSV",
      webDownloadUrl: () => {
        const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
        return { url: URL.createObjectURL(blob), revoke: true };
      },
    });
  }

  public static async exportImage(filename: string, base64DataUrl: string): Promise<boolean> {
    const rawBase64 = base64DataUrl.replace(/^data:image\/[a-z]+;base64,/, "");
    return this.exportFile({
      filename,
      data: rawBase64,
      shareText: `Laporan Komparasi Biometrik Gait: ${filename}`,
      dialogTitle: "Simpan atau Bagikan Gambar Komparasi",
      itemLabel: "Gambar komparasi",
      webDownloadUrl: () => ({ url: base64DataUrl, revoke: false }),
    });
  }

  /**
   * Mengekspor beberapa gambar PNG terpisah sekaligus (1 log = 1 file PNG HD).
   * Di Android native: menyimpan seluruh file lalu membuka dialog Share multi-file sekaligus.
   */
  public static async exportMultipleImages(
    items: Array<{ filename: string; base64DataUrl: string }>
  ): Promise<number> {
    if (!items || items.length === 0) return 0;

    if (items.length === 1) {
      const ok = await this.exportImage(items[0].filename, items[0].base64DataUrl);
      return ok ? 1 : 0;
    }

    try {
      if (Capacitor.isNativePlatform()) {
        const savedUris: string[] = [];
        let allInPublicDocs = true;

        for (const item of items) {
          const rawBase64 = item.base64DataUrl.replace(/^data:image\/[a-z]+;base64,/, "");
          const { uri, inPublicDocuments } = await this.writeNativeWithFallback(item.filename, rawBase64);
          savedUris.push(uri);
          if (!inPublicDocuments) allInPublicDocs = false;
        }

        try {
          const canShareRes = await Share.canShare();
          if (canShareRes.value && savedUris.length > 0) {
            await Share.share({
              files: savedUris,
              dialogTitle: `Simpan atau Bagikan ${savedUris.length} Gambar PNG`,
            });
            dialogService.toast.success(`${savedUris.length} gambar PNG siap dibagikan`, {
              description: items.map((i) => i.filename).slice(0, 2).join(", ") + (items.length > 2 ? ` (+${items.length - 2} lainnya)` : ""),
            });
          } else {
            dialogService.toast.success(
              allInPublicDocs
                ? `${savedUris.length} gambar tersimpan di Dokumen`
                : `${savedUris.length} gambar tersimpan di penyimpanan aplikasi`
            );
          }
        } catch {
          dialogService.toast.success(
            allInPublicDocs
              ? `${savedUris.length} gambar tersimpan di Dokumen`
              : `${savedUris.length} gambar siap di penyimpanan lokal`
          );
        }

        return savedUris.length;
      } else {
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          const a = document.createElement("a");
          a.href = item.base64DataUrl;
          a.download = item.filename;
          a.click();
          if (i < items.length - 1) {
            await new Promise((r) => setTimeout(r, 150));
          }
        }
        dialogService.toast.success(`${items.length} gambar PNG berhasil diunduh`);
        return items.length;
      }
    } catch (err) {
      console.error("Gagal mengekspor batch gambar:", err);
      dialogService.toast.error("Gagal menyimpan kumpulan gambar", {
        description: err instanceof Error ? err.message : String(err),
      });
      return 0;
    }
  }
}
