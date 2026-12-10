/**
 * laptop_print.js - Modul Cetak Jarak Jauh (Telegram -> Printer Laptop Windows 10)
 * Mendukung cetak otomatis PDF, Word, Excel, PowerPoint, Foto/Gambar, & Teks langsung ke printer laptop
 * tanpa pop-up dialog, lengkap dengan pemilih printer, jumlah rangkap, cek status & pembersihan antrean cetak.
 */

import { sendText } from "./telegram.js";
import { cacheLaptopPath, formatBytes, sanitizeFileName } from "./laptop_files.js";

export const MAX_PRINT_FILE_BYTES = 20 * 1024 * 1024; // 20 MB (batas resmi Telegram Bot API getFile)

export const SUPPORTED_PRINT_EXTS = new Set([
  ".pdf",
  ".jpg", ".jpeg", ".png", ".bmp", ".gif",
  ".doc", ".docx", ".rtf",
  ".xls", ".xlsx",
  ".ppt", ".pptx",
  ".txt", ".log", ".csv"
]);

function escapeMd(text) {
  return String(text || "").replace(/([_*`\[])/g, "\\$1");
}

function getFileExt(name) {
  const s = String(name || "").trim().toLowerCase();
  const dot = s.lastIndexOf(".");
  return dot >= 0 ? s.slice(dot) : "";
}

/**
 * Baca preferensi printer & jumlah rangkap tersimpan untuk 1 perangkat laptop
 */
export async function getLaptopPrintPrefs(env, deviceId) {
  const def = { printerName: "", copies: 1 };
  if (!env?.DB || !deviceId) return def;
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key=?")
      .bind(`laptop_print_prefs_${deviceId}`).first();
    if (!row?.value) return def;
    const parsed = JSON.parse(row.value);
    const copies = Math.min(10, Math.max(1, parseInt(parsed?.copies, 10) || 1));
    const printerName = String(parsed?.printerName || "").trim().slice(0, 140);
    return { printerName, copies };
  } catch {
    return def;
  }
}

/**
 * Simpan preferensi printer & jumlah rangkap untuk 1 perangkat laptop
 */
export async function setLaptopPrintPrefs(env, deviceId, patch = {}) {
  const cur = await getLaptopPrintPrefs(env, deviceId);
  const next = {
    printerName: patch.printerName !== undefined
      ? String(patch.printerName || "").trim().slice(0, 140)
      : cur.printerName,
    copies: patch.copies !== undefined
      ? Math.min(10, Math.max(1, parseInt(patch.copies, 10) || 1))
      : cur.copies
  };
  if (env?.DB && deviceId) {
    await env.DB.prepare(
      "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(`laptop_print_prefs_${deviceId}`, JSON.stringify(next)).run().catch(() => {});
  }
  return next;
}

/**
 * Ekstrak media cetak dari pesan Telegram (Dokumen PDF/Office/Gambar/Teks atau Foto)
 */
export function extractTelegramPrintableMedia(message) {
  if (!message) return null;
  if (message.document) {
    const fileName = sanitizeFileName(message.document.file_name || `dokumen_${Date.now()}.pdf`);
    const ext = getFileExt(fileName);
    return {
      fileId: message.document.file_id,
      fileName,
      ext,
      supported: SUPPORTED_PRINT_EXTS.has(ext),
      fileSize: Number(message.document.file_size || 0),
      kind: "Dokumen"
    };
  }
  if (Array.isArray(message.photo) && message.photo.length > 0) {
    const best = message.photo[message.photo.length - 1];
    const cap = message.caption
      ? sanitizeFileName(message.caption).replace(/\.[^.]+$/, "")
      : `foto_cetak_${Date.now()}`;
    return {
      fileId: best.file_id,
      fileName: sanitizeFileName(`${cap}.jpg`),
      ext: ".jpg",
      supported: true,
      fileSize: Number(best.file_size || 0),
      kind: "Foto"
    };
  }
  return null;
}

/**
 * Tampilkan Beranda Cetak Jarak Jauh (Printer) untuk 1 Laptop di Telegram
 */
export async function sendLaptopPrintHome(env, chatId, dev, prefsOverride = null) {
  const devId = dev.device_id;
  const prefs = prefsOverride || (await getLaptopPrintPrefs(env, devId));
  const printerLabel = prefs.printerName || "Otomatis (Printer Fisik Default)";

  const mkCopyBtn = (n) => ({
    text: prefs.copies === n ? `✅ ${n}x` : `${n}x`,
    callback_data: `laptop_pr_cp_${n}_${devId}`
  });

  await sendText(env, chatId,
    `🖨️ *Cetak Jarak Jauh (Telegram → Printer Laptop)*\n\n` +
    `• 💻 *Laptop:* \`${escapeMd(dev.hostname)}\` (${dev.online ? "🟢 ONLINE" : "🔴 OFFLINE"})\n` +
    `• 🖨️ *Printer Tujuan:* \`${escapeMd(printerLabel)}\`\n` +
    `• 📄 *Jumlah Rangkap:* *${prefs.copies}x*\n` +
    `• 📎 *Format Didukung:* PDF, Word (\`.doc/.docx\`), Excel (\`.xls/.xlsx\`), PowerPoint (\`.ppt/.pptx\`), Foto (\`.jpg/.png/.bmp\`), & Teks (\`.txt\`) — maks. *20 MB*.\n\n` +
    `Tekan *🖨️ Kirim File untuk Dicetak* lalu langsung kirim dokumen/foto di chat ini:`,
    {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [{ text: "🖨️ Kirim File untuk Dicetak Sekarang", callback_data: `laptop_pr_go_${devId}` }],
          [
            { text: "📋 Pilih Printer & Cek Status", callback_data: `laptop_pr_ls_${devId}` },
            { text: "🧹 Bersihkan Antrean", callback_data: `laptop_pr_clr_${devId}` }
          ],
          [mkCopyBtn(1), mkCopyBtn(2), mkCopyBtn(3), mkCopyBtn(5)],
          [{ text: "🔙 Kembali ke Menu Laptop", callback_data: "menu_admin_laptop" }]
        ]
      }
    }
  );
}

/**
 * Render hasil daftar printer dari laptop dengan tombol pilih printer 1-klik
 */
export async function sendPrinterListTelegramResult(env, chatId, deviceId, devName, printerData) {
  const rawList = printerData?.printers;
  const printers = Array.isArray(rawList)
    ? rawList
    : (rawList && typeof rawList === "object" ? [rawList] : []);
  const prefs = await getLaptopPrintPrefs(env, deviceId);

  const lines = [];
  const kb = [];

  for (let i = 0; i < printers.length; i++) {
    const p = printers[i];
    const pName = String(p?.name || "").trim();
    if (!pName) continue;
    const isDef = Boolean(p?.isDefault);
    const isVirt = Boolean(p?.isVirtual);
    const isOff = Boolean(p?.isOffline);
    const jobs = Math.max(0, Number(p?.jobCount || 0));
    const statusTxt = String(p?.status || (isOff ? "Offline" : "Siap"));
    const selectedMark = prefs.printerName === pName ? " ✅" : "";

    const icon = isVirt ? "📄" : (isOff ? "🔴" : "🟢");
    const tags = [];
    if (isDef) tags.push("Default");
    if (isVirt) tags.push("Virtual");
    if (jobs > 0) tags.push(`${jobs} antrean`);
    const tagStr = tags.length > 0 ? ` _(${tags.join(", ")})_` : "";

    lines.push(`${i + 1}. ${icon} *${escapeMd(pName)}*${selectedMark}${tagStr}\n   Status: \`${escapeMd(statusTxt)}\`${p?.port ? ` | Port: \`${escapeMd(p.port)}\`` : ""}`);

    if (!isVirt) {
      const code = await cacheLaptopPath(env, deviceId, pName, 0, pName);
      kb.push([{
        text: `${prefs.printerName === pName ? "✅" : "🖨️"} Pilih: ${pName.slice(0, 38)}`,
        callback_data: `laptop_pr_set_${code}`
      }]);
    }
  }

  kb.push([{ text: "⭐ Gunakan Printer Fisik Default (Otomatis)", callback_data: `laptop_pr_def_${deviceId}` }]);
  kb.push([
    { text: "🖨️ Kirim File untuk Dicetak", callback_data: `laptop_pr_go_${deviceId}` },
    { text: "🧹 Bersihkan Antrean", callback_data: `laptop_pr_clr_${deviceId}` }
  ]);
  kb.push([
    { text: "🔄 Cek Ulang Printer", callback_data: `laptop_pr_ls_${deviceId}` },
    { text: "💻 Menu Laptop", callback_data: "menu_admin_laptop" }
  ]);

  const body = lines.length > 0
    ? lines.join("\n")
    : "_(Tidak ada printer yang terdeteksi di Windows 10 ini. Pastikan driver/kabel printer sudah terpasang.)_";

  await sendText(env, chatId,
    `📋 *Daftar Printer di* \`${escapeMd(devName)}\`\n` +
    `Aktif saat ini: \`${escapeMd(prefs.printerName || "Otomatis (Printer Fisik Default)")}\` (${prefs.copies}x)\n\n` +
    `${body}\n\n` +
    `_Ketuk salah satu printer fisik di bawah untuk menjadikannya printer tujuan cetak:_`,
    {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: kb }
    }
  );
}

/**
 * Generator blok kode PowerShell 5.1 untuk Cetak Jarak Jauh (disisipkan ke task_runner.ps1)
 * Menangani: print_printers, print_clear_queue, dan print_file (PDF, Office, Gambar, Teks).
 * Murni ASCII agar 100% aman di Windows 10 PowerShell 5.1.
 */
export function renderWindowsPrintTasksPs1Lines() {
  return [
    "  function Test-IsVirtualPrinter([string]$PName) {",
    "    if (-not $PName) { return $true }",
    "    return ($PName -match '(?i)Microsoft Print to PDF|Microsoft XPS|OneNote|Fax|Adobe PDF|Foxit.*PDF Printer|CutePDF|Bullzip|PDFCreator|Nitro PDF')",
    "  }",
    "",
    "  function Get-InstalledPrintersList {",
    "    $outList = @()",
    "    $defaultName = ''",
    "    try {",
    "      $defObj = Get-CimInstance -ClassName Win32_Printer -Filter 'Default = True' -ErrorAction SilentlyContinue | Select-Object -First 1",
    "      if ($defObj -and $defObj.Name) { $defaultName = [string]$defObj.Name }",
    "    } catch {}",
    "    $wmiList = @()",
    "    try { $wmiList = @(Get-CimInstance -ClassName Win32_Printer -ErrorAction SilentlyContinue) } catch { $wmiList = @() }",
    "    if ($wmiList.Count -gt 0) {",
    "      foreach ($wp in $wmiList) {",
    "        $pn = [string]$wp.Name",
    "        if (-not $pn) { continue }",
    "        $isOff = [bool]$wp.WorkOffline",
    "        $stLabel = if ($isOff) { 'Offline' } else { 'Siap' }",
    "        if ($wp.PrinterStatus -eq 4) { $stLabel = 'Sedang Mencetak' }",
    "        elseif ($wp.PrinterStatus -eq 5) { $stLabel = 'Warming Up' }",
    "        elseif ($wp.PrinterStatus -eq 6) { $stLabel = 'Stopped' }",
    "        elseif ($wp.PrinterStatus -eq 7) { $stLabel = 'Offline'; $isOff = $true }",
    "        $jc = 0",
    "        try { $jc = @(Get-CimInstance -ClassName Win32_PrintJob -ErrorAction SilentlyContinue | Where-Object { $_.Name -like \"$pn,*\" }).Count } catch { $jc = 0 }",
    "        $outList += @{",
    "          name = $pn",
    "          isDefault = ([bool]$wp.Default -or ($pn -eq $defaultName))",
    "          isVirtual = (Test-IsVirtualPrinter $pn)",
    "          isOffline = $isOff",
    "          status = $stLabel",
    "          port = [string]$wp.PortName",
    "          jobCount = [int]$jc",
    "        }",
    "      }",
    "    }",
    "    return @($outList | Sort-Object @{ Expression = { $_.isVirtual }; Ascending = $true }, @{ Expression = { $_.isDefault }; Descending = $true }, @{ Expression = { $_.name }; Ascending = $true })",
    "  }",
    "",
    "  function Resolve-TargetPrinter([string]$Requested) {",
    "    $allPrn = @(Get-InstalledPrintersList)",
    "    if ($allPrn.Count -eq 0) { return @{ ok = $false; error = 'Tidak ada printer yang terpasang di Windows 10 ini.' } }",
    "    if ($Requested) {",
    "      $exact = $allPrn | Where-Object { $_.name -eq $Requested } | Select-Object -First 1",
    "      if ($exact) { return @{ ok = $true; printer = $exact } }",
    "      return @{ ok = $false; error = \"Printer '$Requested' tidak ditemukan lagi di laptop. Silakan pilih ulang di Daftar Printer.\" }",
    "    }",
    "    $realDef = $allPrn | Where-Object { $_.isDefault -and (-not $_.isVirtual) } | Select-Object -First 1",
    "    if ($realDef) { return @{ ok = $true; printer = $realDef } }",
    "    $realOnline = $allPrn | Where-Object { (-not $_.isVirtual) -and (-not $_.isOffline) } | Select-Object -First 1",
    "    if ($realOnline) { return @{ ok = $true; printer = $realOnline } }",
    "    $realAny = $allPrn | Where-Object { -not $_.isVirtual } | Select-Object -First 1",
    "    if ($realAny) { return @{ ok = $true; printer = $realAny } }",
    "    $vNames = ($allPrn | ForEach-Object { $_.name }) -join ', '",
    "    return @{ ok = $false; error = \"Tidak ditemukan printer fisik di laptop (hanya ada printer virtual: $vNames). Sambungkan printer fisik atau install drivernya terlebih dahulu.\" }",
    "  }",
    "",
    "  function Find-SumatraExe {",
    "    $cmdS = Get-Command SumatraPDF.exe -ErrorAction SilentlyContinue",
    "    if ($cmdS -and $cmdS.Source -and (Test-Path -LiteralPath $cmdS.Source)) { return $cmdS.Source }",
    "    $candidates = @(",
    "      (Join-Path $env:LOCALAPPDATA 'SumatraPDF\\SumatraPDF.exe'),",
    "      'C:\\Program Files\\SumatraPDF\\SumatraPDF.exe',",
    "      'C:\\Program Files (x86)\\SumatraPDF\\SumatraPDF.exe',",
    "      (Join-Path $ScriptDir 'tools\\SumatraPDF.exe')",
    "    )",
    "    foreach ($cp in $candidates) {",
    "      if ($cp -and (Test-Path -LiteralPath $cp)) { return $cp }",
    "    }",
    "    return $null",
    "  }",
    "",
    "  function Print-ImageNative([string]$FilePath, [string]$PrinterName, [int]$Copies) {",
    "    Add-Type -AssemblyName System.Drawing",
    "    $imgObj = [System.Drawing.Image]::FromFile($FilePath)",
    "    $pDoc = New-Object System.Drawing.Printing.PrintDocument",
    "    try {",
    "      $pDoc.PrinterSettings.PrinterName = $PrinterName",
    "      $pDoc.PrinterSettings.Copies = [int16]([Math]::Max(1, [Math]::Min(10, $Copies)))",
    "      $pDoc.DocumentName = [System.IO.Path]::GetFileName($FilePath)",
    "      $pDoc.DefaultPageSettings.Landscape = ($imgObj.Width -gt $imgObj.Height)",
    "      $pDoc.PrintController = New-Object System.Drawing.Printing.StandardPrintController",
    "      $script:mlgImgPrint = $imgObj",
    "      $pDoc.add_PrintPage({",
    "        param($srcObj, $evArgs)",
    "        $im = $script:mlgImgPrint",
    "        $mb = $evArgs.MarginBounds",
    "        $ratio = [Math]::Min(($mb.Width / [double]$im.Width), ($mb.Height / [double]$im.Height))",
    "        $drawW = [int][Math]::Floor($im.Width * $ratio)",
    "        $drawH = [int][Math]::Floor($im.Height * $ratio)",
    "        $drawX = $mb.Left + [int][Math]::Floor(($mb.Width - $drawW) / 2)",
    "        $drawY = $mb.Top + [int][Math]::Floor(($mb.Height - $drawH) / 2)",
    "        $evArgs.Graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic",
    "        $evArgs.Graphics.DrawImage($im, $drawX, $drawY, $drawW, $drawH)",
    "        $evArgs.HasMorePages = $false",
    "      })",
    "      $pDoc.Print()",
    "      return @{ ok = $true; engine = 'Windows Native Image Print' }",
    "    } finally {",
    "      $script:mlgImgPrint = $null",
    "      try { $pDoc.Dispose() } catch {}",
    "      try { $imgObj.Dispose() } catch {}",
    "    }",
    "  }",
    "",
    "  function Print-TextNative([string]$FilePath, [string]$PrinterName, [int]$Copies) {",
    "    Add-Type -AssemblyName System.Drawing",
    "    $rawLines = @(Get-Content -LiteralPath $FilePath -Encoding UTF8 -ErrorAction SilentlyContinue)",
    "    if ($rawLines.Count -eq 0) { $rawLines = @('(Dokumen kosong)') }",
    "    $pDoc = New-Object System.Drawing.Printing.PrintDocument",
    "    $fontObj = New-Object System.Drawing.Font('Consolas', 10)",
    "    try {",
    "      $pDoc.PrinterSettings.PrinterName = $PrinterName",
    "      $pDoc.PrinterSettings.Copies = [int16]([Math]::Max(1, [Math]::Min(10, $Copies)))",
    "      $pDoc.DocumentName = [System.IO.Path]::GetFileName($FilePath)",
    "      $pDoc.PrintController = New-Object System.Drawing.Printing.StandardPrintController",
    "      $script:mlgTxtCtx = @{ lines = $rawLines; idx = 0; font = $fontObj }",
    "      $pDoc.add_PrintPage({",
    "        param($srcObj, $evArgs)",
    "        $ctx = $script:mlgTxtCtx",
    "        $fnt = $ctx.font",
    "        $mb = $evArgs.MarginBounds",
    "        $lineH = $fnt.GetHeight($evArgs.Graphics)",
    "        if ($lineH -le 0) { $lineH = 16 }",
    "        $yPos = [single]$mb.Top",
    "        $sf = New-Object System.Drawing.StringFormat",
    "        while ($ctx.idx -lt $ctx.lines.Count) {",
    "          $lnTxt = [string]$ctx.lines[$ctx.idx]",
    "          $rectF = New-Object System.Drawing.RectangleF([single]$mb.Left, $yPos, [single]$mb.Width, [single]([Math]::Max($lineH, $mb.Bottom - $yPos)))",
    "          $sz = $evArgs.Graphics.MeasureString($lnTxt, $fnt, [int]$mb.Width, $sf)",
    "          $neededH = [Math]::Max($lineH, $sz.Height)",
    "          if (($yPos + $neededH) -gt $mb.Bottom -and $yPos -gt $mb.Top) {",
    "            $evArgs.HasMorePages = $true",
    "            return",
    "          }",
    "          $evArgs.Graphics.DrawString($lnTxt, $fnt, [System.Drawing.Brushes]::Black, $rectF, $sf)",
    "          $yPos += $neededH",
    "          $ctx.idx++",
    "        }",
    "        $evArgs.HasMorePages = $false",
    "      })",
    "      $pDoc.Print()",
    "      return @{ ok = $true; engine = 'Windows Native Text Print' }",
    "    } finally {",
    "      $script:mlgTxtCtx = $null",
    "      try { $pDoc.Dispose() } catch {}",
    "      try { $fontObj.Dispose() } catch {}",
    "    }",
    "  }",
    "",
    "  function Print-PdfFile([string]$FilePath, [string]$PrinterName, [int]$Copies) {",
    "    $sumatra = Find-SumatraExe",
    "    if (-not $sumatra) {",
    "      # Cek Foxit atau Adobe Reader terlebih dahulu sebelum auto-pasang SumatraPDF",
    "      $foxitList = @('C:\\Program Files (x86)\\Foxit Software\\Foxit PDF Reader\\FoxitPDFReader.exe', 'C:\\Program Files\\Foxit Software\\Foxit PDF Reader\\FoxitPDFReader.exe', 'C:\\Program Files (x86)\\Foxit Software\\Foxit Reader\\FoxitReader.exe')",
    "      foreach ($fx in $foxitList) {",
    "        if (Test-Path -LiteralPath $fx) {",
    "          for ($ci = 0; $ci -lt $Copies; $ci++) {",
    "            $fxArgs = \"/t `\"$FilePath`\" `\"$PrinterName`\"\"",
    "            $pr = Start-Process -FilePath $fx -ArgumentList $fxArgs -WindowStyle Hidden -PassThru",
    "            $null = $pr.Handle",
    "            $done = $pr.WaitForExit(30000)",
    "            if (-not $done) { try { $pr.Kill() } catch {}; return @{ ok = $false; error = 'Foxit PDF Reader timeout saat mengirim dokumen ke printer.' } }",
    "            if ($pr.ExitCode -ne 0) { return @{ ok = $false; error = \"Foxit PDF Reader gagal (exit code $($pr.ExitCode)).\" } }",
    "          }",
    "          return @{ ok = $true; engine = 'Foxit PDF Reader' }",
    "        }",
    "      }",
    "      $adobeList = @('C:\\Program Files\\Adobe\\Acrobat DC\\Acrobat\\Acrobat.exe', 'C:\\Program Files (x86)\\Adobe\\Acrobat Reader DC\\Reader\\AcroRd32.exe', 'C:\\Program Files\\Adobe\\Acrobat Reader DC\\Reader\\AcroRd32.exe')",
    "      foreach ($ad in $adobeList) {",
    "        if (Test-Path -LiteralPath $ad) {",
    "          for ($ci = 0; $ci -lt $Copies; $ci++) {",
    "            $adArgs = \"/N /T `\"$FilePath`\" `\"$PrinterName`\"\"",
    "            $pr = Start-Process -FilePath $ad -ArgumentList $adArgs -WindowStyle Hidden -PassThru",
    "            Start-Sleep -Seconds 6",
    "            try { if (-not $pr.HasExited) { $pr.CloseMainWindow() | Out-Null; Start-Sleep -Seconds 1; if (-not $pr.HasExited) { $pr.Kill() } } } catch {}",
    "          }",
    "          return @{ ok = $true; engine = 'Adobe Acrobat/Reader' }",
    "        }",
    "      }",
    "      # Tidak ada PDF reader silent -> pasang SumatraPDF 1x secara otomatis lewat WinGet agar cetak PDF selalu lancar",
    "      $wg = Ensure-Winget",
    "      if ($wg) {",
    "        Send-TaskAck 'RUNNING' 'Menyiapkan mesin cetak PDF ringan (SumatraPDF) untuk pertama kali (~20 detik)...'",
    "        $null = Install-OneWingetApp -WingetExe $wg -PkgId 'SumatraPDF.SumatraPDF'",
    "        Start-Sleep -Seconds 2",
    "        $sumatra = Find-SumatraExe",
    "      }",
    "    }",
    "    if ($sumatra) {",
    "      $sArgs = \"-print-to `\"$PrinterName`\" -print-settings `\"${Copies}x`\" -silent `\"$FilePath`\"\"",
    "      $pr = Start-Process -FilePath $sumatra -ArgumentList $sArgs -WindowStyle Hidden -PassThru",
    "      $null = $pr.Handle",
    "      $done = $pr.WaitForExit(60000)",
    "      if (-not $done) { try { $pr.Kill() } catch {}; return @{ ok = $false; error = 'SumatraPDF timeout; Windows belum mengonfirmasi pengiriman dokumen ke antrean printer.' } }",
    "      if ($pr.ExitCode -ne 0) { return @{ ok = $false; error = \"SumatraPDF gagal (exit code $($pr.ExitCode)).\" } }",
    "      return @{ ok = $true; engine = 'SumatraPDF Silent Engine' }",
    "    }",
    "    # Fallback terakhir: Windows Shell PrintTo",
    "    try {",
    "      for ($ci = 0; $ci -lt $Copies; $ci++) {",
    "        Start-Process -FilePath $FilePath -Verb PrintTo -ArgumentList \"`\"$PrinterName`\"\" -WindowStyle Hidden",
    "        Start-Sleep -Seconds 4",
    "      }",
    "      return @{ ok = $true; engine = 'Windows Shell PrintTo' }",
    "    } catch {",
    "      return @{ ok = $false; error = \"Gagal mencetak PDF karena belum ada pembaca PDF silent (SumatraPDF/Adobe/Foxit). Pasang SumatraPDF lewat menu Install Aplikasi -> Cari: SumatraPDF.\" }",
    "    }",
    "  }",
    "",
    "  function Print-OfficeFile([string]$FilePath, [string]$ExtLower, [string]$PrinterName, [int]$Copies) {",
    "    $origDef = ''",
    "    $wshNet = $null",
    "    try {",
    "      $defP = Get-CimInstance -ClassName Win32_Printer -Filter 'Default = True' -ErrorAction SilentlyContinue | Select-Object -First 1",
    "      if ($defP -and $defP.Name) { $origDef = [string]$defP.Name }",
    "      $wshNet = New-Object -ComObject WScript.Network",
    "      if ($PrinterName -and $PrinterName -ne $origDef) { $wshNet.SetDefaultPrinter($PrinterName) }",
    "    } catch {}",
    "    try {",
    "      if ($ExtLower -in @('.doc', '.docx', '.rtf')) {",
    "        $wApp = $null; $wDoc = $null",
    "        try {",
    "          $wApp = New-Object -ComObject Word.Application",
    "          $wApp.Visible = $false",
    "          $wApp.DisplayAlerts = 0",
    "          $wDoc = $wApp.Documents.Open($FilePath, $false, $true)",
    "          $miss = [System.Reflection.Missing]::Value",
    "          $wDoc.PrintOut($false, $false, 0, $miss, $miss, $miss, 0, $Copies)",
    "          Start-Sleep -Seconds 2",
    "          return @{ ok = $true; engine = 'Microsoft Word COM' }",
    "        } catch {",
    "          Write-TaskLog \"Word COM gagal: $($_.Exception.Message)\"",
    "        } finally {",
    "          if ($wDoc) { try { $wDoc.Close($false) } catch {} }",
    "          if ($wApp) { try { $wApp.Quit($false) } catch {} }",
    "        }",
    "      } elseif ($ExtLower -in @('.xls', '.xlsx')) {",
    "        $xApp = $null; $xWb = $null",
    "        try {",
    "          $xApp = New-Object -ComObject Excel.Application",
    "          $xApp.Visible = $false",
    "          $xApp.DisplayAlerts = $false",
    "          $xWb = $xApp.Workbooks.Open($FilePath, 0, $true)",
    "          $miss = [System.Reflection.Missing]::Value",
    "          $xWb.PrintOut($miss, $miss, $Copies, $false)",
    "          Start-Sleep -Seconds 2",
    "          return @{ ok = $true; engine = 'Microsoft Excel COM' }",
    "        } catch {",
    "          Write-TaskLog \"Excel COM gagal: $($_.Exception.Message)\"",
    "        } finally {",
    "          if ($xWb) { try { $xWb.Close($false) } catch {} }",
    "          if ($xApp) { try { $xApp.Quit() } catch {} }",
    "        }",
    "      } elseif ($ExtLower -in @('.ppt', '.pptx')) {",
    "        $pApp = $null; $pPres = $null",
    "        try {",
    "          $pApp = New-Object -ComObject PowerPoint.Application",
    "          $pPres = $pApp.Presentations.Open($FilePath, $true, $false, $false)",
    "          $pPres.PrintOptions.NumberOfCopies = $Copies",
    "          $pPres.PrintOut()",
    "          Start-Sleep -Seconds 2",
    "          return @{ ok = $true; engine = 'Microsoft PowerPoint COM' }",
    "        } catch {",
    "          Write-TaskLog \"PowerPoint COM gagal: $($_.Exception.Message)\"",
    "        } finally {",
    "          if ($pPres) { try { $pPres.Close() } catch {} }",
    "          if ($pApp) { try { $pApp.Quit() } catch {} }",
    "        }",
    "      }",
    "      # Fallback LibreOffice headless jika MS Office tidak terpasang",
    "      $loPaths = @('C:\\Program Files\\LibreOffice\\program\\soffice.exe', 'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe')",
    "      foreach ($lp in $loPaths) {",
    "        if (Test-Path -LiteralPath $lp) {",
    "          for ($ci = 0; $ci -lt $Copies; $ci++) {",
    "            $loArgs = \"--headless --norestore --pt `\"$PrinterName`\" `\"$FilePath`\"\"",
    "            $pr = Start-Process -FilePath $lp -ArgumentList $loArgs -WindowStyle Hidden -PassThru",
    "            $null = $pr.Handle",
    "            $done = $pr.WaitForExit(45000)",
    "            if (-not $done) { try { $pr.Kill() } catch {}; return @{ ok = $false; error = 'LibreOffice timeout saat mengirim dokumen ke printer.' } }",
    "            if ($pr.ExitCode -ne 0) { return @{ ok = $false; error = \"LibreOffice gagal (exit code $($pr.ExitCode)).\" } }",
    "          }",
    "          return @{ ok = $true; engine = 'LibreOffice Headless' }",
    "        }",
    "      }",
    "      # Fallback Shell Print",
    "      for ($ci = 0; $ci -lt $Copies; $ci++) {",
    "        Start-Process -FilePath $FilePath -Verb Print -WindowStyle Hidden",
    "        Start-Sleep -Seconds 4",
    "      }",
    "      return @{ ok = $true; engine = 'Windows Shell Print' }",
    "    } catch {",
    "      return @{ ok = $false; error = \"Gagal mencetak dokumen Office ($ExtLower): $($_.Exception.Message). Pastikan Microsoft Office atau LibreOffice terpasang di laptop.\" }",
    "    } finally {",
    "      if ($wshNet -and $origDef -and $origDef -ne $PrinterName) {",
    "        try { $wshNet.SetDefaultPrinter($origDef) } catch {}",
    "      }",
    "    }",
    "  }",
    "",
    "  if ($Action -eq 'print_printers') {",
    "    $pList = @(Get-InstalledPrintersList)",
    "    Send-TaskAck 'DONE' 'OK' @{ printerList = @{ printers = $pList } }",
    "    exit 0",
    "  }",
    "",
    "  if ($Action -eq 'print_clear_queue') {",
    "    $reqPrn = if ($Payload -and $Payload.printerName) { [string]$Payload.printerName } else { '' }",
    "    $cleared = 0",
    "    try {",
    "      $jobs = @(Get-CimInstance -ClassName Win32_PrintJob -ErrorAction SilentlyContinue)",
    "      foreach ($jb in $jobs) {",
    "        if ((-not $reqPrn) -or ($jb.Name -like \"$reqPrn,*\")) {",
    "          try { Remove-CimInstance -InputObject $jb -ErrorAction SilentlyContinue; $cleared++ } catch {}",
    "        }",
    "      }",
    "    } catch {}",
    "    if ($cleared -gt 0) {",
    "      Send-TaskAck 'DONE' \"Berhasil menghapus $cleared antrean cetak yang tersangkut.\"",
    "    } else {",
    "      Send-TaskAck 'DONE' 'Antrean cetak sudah bersih (0 dokumen menunggu).'",
    "    }",
    "    exit 0",
    "  }",
    "",
    "  if ($Action -eq 'print_file') {",
    "    $reqPrn = if ($Payload -and $Payload.printerName) { [string]$Payload.printerName } else { '' }",
    "    $copies = if ($Payload -and $Payload.copies) { [Math]::Max(1, [Math]::Min(10, [int]$Payload.copies)) } else { 1 }",
    "    $rawFname = if ($Payload -and $Payload.fileName) { [string]$Payload.fileName } else { 'dokumen.pdf' }",
    "    $resolvedPrn = Resolve-TargetPrinter $reqPrn",
    "    if (-not $resolvedPrn.ok) {",
    "      Send-TaskAck 'FAILED' ([string]$resolvedPrn.error)",
    "      exit 0",
    "    }",
    "    $targetPrinter = $resolvedPrn.printer",
    "    $pName = [string]$targetPrinter.name",
    "    $safeName = ($rawFname -replace '[\\\\/:*?\"<>|]', '_').Trim()",
    "    if (-not $safeName -or $safeName -eq '.' -or $safeName -eq '..') { $safeName = \"cetak_$(Get-Date -Format 'yyyyMMdd_HHmmss').pdf\" }",
    "    $extLow = ([System.IO.Path]::GetExtension($safeName)).ToLower()",
    "    $tmpDir = Join-Path $env:TEMP (\"mlg_print_\" + [Guid]::NewGuid().ToString('N').Substring(0, 8))",
    "    New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null",
    "    $tmpFile = Join-Path $tmpDir $safeName",
    "    try {",
    "      $dlUrl = \"$WorkerOrigin/api/laptop/file-download?commandId=$([System.Uri]::EscapeDataString($CommandId))\"",
    "      Invoke-WebRequest -Uri $dlUrl -Headers @{ 'x-laptop-token' = $Token } -OutFile $tmpFile -UseBasicParsing -TimeoutSec 180",
    "      $dlInfo = Get-Item -LiteralPath $tmpFile",
    "      if ($dlInfo.Length -le 0) {",
    "        Send-TaskAck 'FAILED' 'File yang diunduh kosong (0 byte).'",
    "        exit 0",
    "      }",
    "      $printRes = $null",
    "      if ($extLow -in @('.jpg', '.jpeg', '.png', '.bmp', '.gif')) {",
    "        $printRes = Print-ImageNative -FilePath $tmpFile -PrinterName $pName -Copies $copies",
    "      } elseif ($extLow -in @('.txt', '.log', '.csv')) {",
    "        $printRes = Print-TextNative -FilePath $tmpFile -PrinterName $pName -Copies $copies",
    "      } elseif ($extLow -eq '.pdf') {",
    "        $printRes = Print-PdfFile -FilePath $tmpFile -PrinterName $pName -Copies $copies",
    "      } elseif ($extLow -in @('.doc', '.docx', '.rtf', '.xls', '.xlsx', '.ppt', '.pptx')) {",
    "        $printRes = Print-OfficeFile -FilePath $tmpFile -ExtLower $extLow -PrinterName $pName -Copies $copies",
    "      } else {",
    "        Send-TaskAck 'FAILED' \"Format file '$extLow' belum didukung untuk cetak otomatis. Gunakan PDF, Word, Excel, PowerPoint, Foto (JPG/PNG), atau TXT.\"",
    "        exit 0",
    "      }",
    "      if ($printRes -and $printRes.ok) {",
    "        $warnOff = if ($targetPrinter.isOffline) { \"`nCatatan: Windows menandai printer sedang Offline - dokumen sudah masuk antrean dan akan tercetak begitu printer menyala/tersambung.\" } else { '' }",
    "        Send-TaskAck 'DONE' \"Dokumen berhasil dikirim ke printer!`nFile: $safeName`nPrinter: $pName`nJumlah: ${copies}x`nMesin: $($printRes.engine)$warnOff\"",
    "      } else {",
    "        $errDetail = if ($printRes -and $printRes.error) { [string]$printRes.error } else { 'Gagal mengirim dokumen ke spooler printer.' }",
    "        Send-TaskAck 'FAILED' $errDetail",
    "      }",
    "    } catch {",
    "      Send-TaskAck 'FAILED' \"Gagal memproses cetak '$safeName': $($_.Exception.Message)\"",
    "    } finally {",
    "      Start-Sleep -Seconds 2",
    "      try { if (Test-Path -LiteralPath $tmpDir) { Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue } } catch {}",
    "    }",
    "    exit 0",
    "  }",
    ""
  ];
}
