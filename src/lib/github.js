export async function getActiveGitHubToken(env) {
  try {
    if (env.DB) {
      const row = await env.DB.prepare("SELECT value FROM settings WHERE key='github_token'").first();
      if (row?.value && row.value.trim().length > 0) {
        return row.value.trim();
      }
    }
  } catch (e) {
    console.error("Gagal membaca github_token dari settings:", e);
  }
  return env.GITHUB_TOKEN || "";
}

export async function hasCustomGitHubToken(env) {
  try {
    if (env.DB) {
      const row = await env.DB.prepare("SELECT value FROM settings WHERE key='github_token'").first();
      return Boolean(row?.value && row.value.trim().length > 0);
    }
  } catch {
    return false;
  }
  return false;
}

export async function validateGitHubToken(token, repo = "sakahayang-code/multimedia-ai-bot") {
  const clean = String(token || "").trim();
  if (clean.length < 10) return { ok: false, error: "Token GitHub terlalu pendek atau tidak valid." };
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}`, {
      headers: {
        Authorization: `Bearer ${clean}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "Multimediatama-AI-Bot"
      }
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      return { ok: false, error: data.message || `GitHub API error (${res.status})` };
    }
    const repoData = await res.json();
    return { ok: true, repo: repoData.full_name, permissions: repoData.permissions };
  } catch (e) {
    return { ok: false, error: e.message || "Gagal menghubungi API GitHub." };
  }
}

export function maskGitHubToken(token) {
  if (!token) return "(belum diatur)";
  const trimmed = String(token).trim();
  if (trimmed.length <= 8) return "********";
  return trimmed.slice(0, 4) + "..." + trimmed.slice(-4);
}

export async function uploadFileToGitHub(env, { fileName, bytes, notes = "", repo = "sakahayang-code/multimedia-ai-bot", branch = "main" }) {
  const token = await getActiveGitHubToken(env);
  if (!token) {
    return { ok: false, error: "Token GitHub belum dikonfigurasi. Atur melalui perintah /setghtoken di Telegram atau di Web Dashboard Admin." };
  }

  const safeName = fileName.replace(/[/\\:*?"<>|\0]/g, "_").trim();
  const path = `archives/${safeName}`;
  const encodedPath = `archives/${encodeURIComponent(safeName)}`;

  // 1. Cek apakah file sudah ada di repo (untuk mendapatkan SHA jika ada)
  let sha = null;
  try {
    const checkRes = await fetch(`https://api.github.com/repos/${repo}/contents/${encodedPath}?ref=${branch}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "Multimediatama-AI-Bot"
      }
    });
    if (checkRes.ok) {
      const existing = await checkRes.json();
      if (existing?.sha) sha = existing.sha;
    } else {
      // Coba fallback ke sanitized underscore jika file lama
      const legacyPath = `archives/${encodeURIComponent(fileName.replace(/[^a-zA-Z0-9._-]/g, "_"))}`;
      const legacyRes = await fetch(`https://api.github.com/repos/${repo}/contents/${legacyPath}?ref=${branch}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "Multimediatama-AI-Bot"
        }
      });
      if (legacyRes.ok) {
        const legacyExisting = await legacyRes.json();
        if (legacyExisting?.sha) sha = legacyExisting.sha;
      }
    }
  } catch {}

  // 2. Encode bytes to base64
  let base64Content = "";
  if (typeof bytes === "string") {
    base64Content = btoa(bytes);
  } else {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let binary = "";
    const step = 0x8000;
    for (let i = 0; i < u8.length; i += step) {
      binary += String.fromCharCode(...u8.subarray(i, i + step));
    }
    base64Content = btoa(binary);
  }

  // 3. Commit / Upload ke GitHub
  const commitMsg = notes
    ? `docs(archives): simpan ${safeName} - ${notes.slice(0, 50)}`
    : `docs(archives): simpan ${safeName}`;

  const body = {
    message: commitMsg,
    content: base64Content,
    branch
  };
  if (sha) body.sha = sha;

  const putRes = await fetch(`https://api.github.com/repos/${repo}/contents/${encodedPath}`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "Multimediatama-AI-Bot"
    },
    body: JSON.stringify(body)
  });

  const putData = await putRes.json().catch(() => ({}));
  if (!putRes.ok) {
    throw new Error(putData?.message || `Gagal menyimpan ke GitHub (${putRes.status})`);
  }

  const content = putData.content || {};
  return {
    ok: true,
    htmlUrl: content.html_url || `https://github.com/${repo}/blob/${branch}/archives/${encodeURIComponent(safeName)}`,
    downloadUrl: content.download_url || `https://raw.githubusercontent.com/${repo}/${branch}/archives/${encodeURIComponent(safeName)}`,
    sha: content.sha,
    path
  };
}

export async function deleteFileFromGitHub(env, { fileName, repo = "sakahayang-code/multimedia-ai-bot", branch = "main" }) {
  const token = await getActiveGitHubToken(env);
  if (!token) return { ok: false, error: "Token GitHub tidak tersedia" };

  const safeName = fileName.replace(/[/\\:*?"<>|\0]/g, "_").trim();
  const encodedPath = `archives/${encodeURIComponent(safeName)}`;
  let targetPath = encodedPath;

  let sha = null;
  try {
    let checkRes = await fetch(`https://api.github.com/repos/${repo}/contents/${encodedPath}?ref=${branch}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "Multimediatama-AI-Bot"
      }
    });
    if (checkRes.ok) {
      const existing = await checkRes.json();
      sha = existing.sha;
    } else {
      // Fallback ke legacy name
      const legacyPath = `archives/${encodeURIComponent(fileName.replace(/[^a-zA-Z0-9._-]/g, "_"))}`;
      const legacyRes = await fetch(`https://api.github.com/repos/${repo}/contents/${legacyPath}?ref=${branch}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "Multimediatama-AI-Bot"
        }
      });
      if (legacyRes.ok) {
        const legacyExisting = await legacyRes.json();
        sha = legacyExisting.sha;
        targetPath = legacyPath;
      }
    }
  } catch {}

  if (!sha) return { ok: false, error: "File tidak ditemukan di GitHub" };

  const delRes = await fetch(`https://api.github.com/repos/${repo}/contents/${targetPath}`, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "Multimediatama-AI-Bot"
    },
    body: JSON.stringify({
      message: `docs(archives): hapus ${safeName}`,
      sha,
      branch
    })
  });

  return { ok: delRes.ok };
}
