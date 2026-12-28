// files.ts - tool สำหรับดาวน์โหลดไฟล์แนบในการ์ด/task
// ความปลอดภัย (no-IDOR): ไม่ใช้ URL สาธารณะ /file/<taskId>/<file> เด็ดขาด
// ทุกคำขอผ่าน backend ที่ (1) บังคับ auth (2) ตรวจว่าผู้ขอเป็น admin/member ของ
// project เจ้าของ task (common.checkInProject)
// สองโหมด:
//   - S3 storage → backend คืน presigned URL อายุ 5 นาที → คืนลิงก์ให้ agent ใช้ curl ได้
//   - local storage (prod วันนี้) → ดึงไบต์ผ่าน /file/download ที่ auth แล้วแล้วส่งให้ agent เอง:
//     รูป → image content block (agent มองเห็น), ไฟล์ text → ข้อความ, อื่น ๆ → เซฟเป็นไฟล์ท้องถิ่นแล้วบอก path

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { mkdir, writeFile, stat, readFile } from "node:fs/promises";
import { join, basename } from "node:path";
import type { ManaClient } from "../client.js";

const MAX_BYTES = 25 * 1024 * 1024; // 25 MB - กันระเบิด context ของ AI client
const MAX_TEXT_CHARS = 50_000;
const SAVE_DIR = "/tmp/manawork-files";
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // ตรง limit ของ backend

function isTextLike(contentType: string, fileName: string): boolean {
  const ct = contentType.toLowerCase();
  if (ct.startsWith("text/") || ct.includes("json") || ct.includes("xml") || ct.includes("csv")) {
    return true;
  }
  return /\.(txt|md|csv|json|xml|log|ya?ml|ini|sql)$/i.test(fileName);
}

// เอกสารของ Office และ OpenDocument, zip, PDF — ไบต์ ไม่ใช่ข้อความ: ชนิดของ .xlsx คือ
// "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ซึ่งมีคำว่า xml อยู่ จึงเคยผ่านการทดสอบข้างบน
// และออกมาเป็นข้อความ (28 ธ.ค. 2026: ตัวอักษรขยะทั้งก้อนในบทสนทนา) — จึงดูไบต์แรกด้วยเสมอ ไม่เชื่อชนิดที่ฝั่งเซิร์ฟเวอร์บอกอย่างเดียว
function looksLikeBytes(buf: Buffer): boolean {
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07)) return true; // zip: .docx .xlsx .pptx .jar …
  if (buf.subarray(0, 5).toString("latin1") === "%PDF-") return true;
  return buf.subarray(0, 8192).includes(0); // a NUL byte in the first 8 KB is not text
}

function guessContentType(fileName: string): string {
  if (/\.(png)$/i.test(fileName)) return "image/png";
  if (/\.(jpe?g)$/i.test(fileName)) return "image/jpeg";
  if (/\.(gif)$/i.test(fileName)) return "image/gif";
  if (/\.(webp)$/i.test(fileName)) return "image/webp";
  return "application/octet-stream";
}

export function registerFileTools(server: McpServer, client: ManaClient) {
  server.tool(
    "download_file",
    "Load a file attached to a task/card: images come back inline (visible to you), text files as text, other binaries are saved to /tmp/manawork-files with their path returned. When the storage backend supports it, an expiring (5 min) download link is returned instead. Find file names in get_task's Files section.",
    {
      taskId: z.string().describe("ID of the task/card the file is attached to"),
      fileName: z.string().describe("File name exactly as shown in get_task output"),
    },
    async ({ taskId, fileName }) => {
      // 1) ขอลิงก์ก่อน — ถ้าได้ presigned URL (S3) คืนลิงก์ให้ใช้ curl ได้เลย
      const link = await client.get<{ url: string; expiresIn?: number }>(
        `/file/link/${encodeURIComponent(taskId)}/${encodeURIComponent(fileName)}`
      );
      if (link.success && link.obj && typeof link.obj.url === "string" && link.obj.url.startsWith("http")) {
        const minutes = link.obj.expiresIn ? Math.round(link.obj.expiresIn / 60) : 5;
        return {
          content: [
            {
              type: "text",
              text: `Download link for **${fileName}** (expires in ${minutes} minute${minutes > 1 ? "s" : ""}):\n${link.obj.url}\n\nFetch it now with curl/wget or a browser. If it expired, call download_file again for a fresh link.`,
            },
          ],
        };
      }

      // 2) local storage — ดึงไบต์ผ่านช่องทางที่ auth แล้วแทน
      const res = await client.getRaw(`/file/download/${encodeURIComponent(taskId)}/${encodeURIComponent(fileName)}`);
      if (!res.ok) {
        return {
          content: [
            {
              type: "text",
              text: `Failed to download "${fileName}": HTTP ${res.status} ${res.statusText} (not found, or you do not have access to this task's project)`,
            },
          ],
        };
      }

      const contentType = res.headers.get("content-type") || guessContentType(fileName);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_BYTES) {
        return {
          content: [
            {
              type: "text",
              text: `"${fileName}" is ${(buf.length / 1048576).toFixed(1)} MB — over the ${MAX_BYTES / 1048576} MB limit for tool output.`,
            },
          ],
        };
      }

      // รูป → image content block (AI มองเห็นรูปได้ทันที)
      if (contentType.startsWith("image/")) {
        return {
          content: [
            { type: "image", data: buf.toString("base64"), mimeType: contentType.split(";")[0].trim() },
            { type: "text", text: `**${fileName}** (${contentType}, ${buf.length} bytes) shown above.` },
          ],
        };
      }

      // ไฟล์ text → ส่งข้อความ (ไบต์ที่ดูไม่ใช่ข้อความ แม้ชนิดจะบอกว่าเป็น → เซฟเป็นไฟล์ตามขั้นล่าง)
      if (isTextLike(contentType, fileName) && !looksLikeBytes(buf)) {
        const text = buf.toString("utf8");
        const clipped = text.length > MAX_TEXT_CHARS;
        return {
          content: [
            {
              type: "text",
              text: `**${fileName}** (${contentType}, ${buf.length} bytes):\n\n${text.slice(0, MAX_TEXT_CHARS)}${clipped ? "\n\n[...truncated...]" : ""}`,
            },
          ],
        };
      }

      // binary อื่น → เซฟท้องถิ่นแล้วบอก path (MCP server รันบนเครื่องเดียวกับ agent)
      // [M3-audit] 0o700/0o600 — เครื่องที่มีผู้ใช้อื่นอ่านไฟล์แนบไม่ได้
      const dir = join(SAVE_DIR, taskId);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const path = join(dir, fileName);
      await writeFile(path, buf, { mode: 0o600 });
      return {
        content: [
          {
            type: "text",
            text: `Saved **${fileName}** (${contentType}, ${buf.length} bytes) to ${path}. Read it from there.`,
          },
        ],
      };
    }
  );

  // [UPLOAD] อัปโหลดไฟล์จากเครื่อง agent ไปแนบกับการ์ด
  // ผ่าน backend ที่ auth + ตรวสิทธิ์ + สแกนมลภาวะ (นามสกุลห้าม / ไฟล์ปลอมตัว / EICAR /
  // SVG ฝังสคริปต์ / ClamAV เมื่อตั้ง CLAMD_HOST) — ไฟล์ที่ไม่ผ่านจะถูกปฏิเสธที่นั่น
  server.tool(
    "upload_file",
    "Attach a local file to a task/card. The backend scans it (dangerous types, disguised executables, malware signatures) and rejects anything suspicious. Max 25 MB.",
    {
      taskId: z.string().describe("ID of the task/card to attach the file to"),
      filePath: z.string().describe("Local path of the file to upload (absolute, or relative to the working directory)"),
      name: z.string().optional().describe("Override the file name shown on the card (defaults to the local file name)"),
    },
    async ({ taskId, filePath, name }) => {
      let info;
      try {
        info = await stat(filePath);
      } catch {
        return { content: [{ type: "text", text: `Cannot read ${filePath}: file not found.` }] };
      }
      if (!info.isFile()) {
        return { content: [{ type: "text", text: `${filePath} is not a regular file.` }] };
      }
      if (info.size > MAX_UPLOAD_BYTES) {
        return {
          content: [
            {
              type: "text",
              text: `${filePath} is ${(info.size / 1048576).toFixed(1)} MB - over the 25 MB limit.`,
            },
          ],
        };
      }
      const buf = await readFile(filePath);
      const fileName = name || basename(filePath);

      const form = new FormData();
      form.append("_id", taskId);
      form.append("file", new Blob([buf]), fileName);

      const res = await client.postMultipart<{ name: string; mimetype: string }>(
        `/upload/file`,
        form
      );
      if (!res.success) {
        return {
          content: [
            { type: "text", text: `Upload rejected: ${res.data || res.message || "unknown reason"}` },
          ],
        };
      }
      return {
        content: [
          {
            type: "text",
            text: `Attached **${res.obj?.name || fileName}** to task ${taskId} (${res.obj?.mimetype || "?"}, ${buf.length} bytes).`,
          },
        ],
      };
    }
  );
}
