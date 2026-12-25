// files.ts - tool สำหรับดาวน์โหลดไฟล์แนบในการ์ด/task
// ออกแบบความปลอดภัย (no-IDOR): ลิงก์ไม่ได้มาจาก URL สาธารณะ /file/<taskId>/<file>
// แต่มาจาก backend endpoint ที่ (1) บังคับ auth (2) ตรวจว่าผู้ขอเป็น admin/member
// ของ project เจ้าของ task (common.checkInProject) (3) S3 คืน presigned URL
// หมดอายุ 5 นาที ผูกกับคีย์เดียว — ใครไม่มีสิทธิ์เดา URL ไม่ได้ และลิงก์ตายเอง

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ManaClient } from "../client.js";

export function registerFileTools(server: McpServer, client: ManaClient) {
  server.tool(
    "download_file",
    "Get a secure, expiring (5 min) download link for a file attached to a task/card. Find file names in get_task's Files section. The link is scoped to your account's access.",
    {
      taskId: z.string().describe("ID of the task/card the file is attached to"),
      fileName: z.string().describe("File name exactly as shown in get_task output"),
    },
    async ({ taskId, fileName }) => {
      const res = await client.get<{ url: string; expiresIn?: number }>(
        `/file/link/${taskId}/${encodeURIComponent(fileName)}`
      );
      if (!res.success || !res.obj || !res.obj.url) {
        return {
          content: [
            {
              type: "text",
              text: `Failed to get download link for "${fileName}": ${res.data || res.message || "not found (or you do not have access)"}`,
            },
          ],
        };
      }
      let url = String(res.obj.url);
      // local storage (dev) คืน path สัมพัทธ์ — เติม baseUrl ให้ (production S3 คืน URL เต็มอยู่แล้ว)
      if (url.startsWith("/")) {
        const base = (process.env.MANA_API_URL || "").replace(/\/+$/, "");
        url = base + url;
      }
      const minutes = res.obj.expiresIn ? Math.round(res.obj.expiresIn / 60) : 5;
      return {
        content: [
          {
            type: "text",
            text: `Download link for **${fileName}** (expires in ${minutes} minute${minutes > 1 ? "s" : ""}):\n${url}\n\nFetch it now with curl/wget or a browser. If it expired, call download_file again for a fresh link.`,
          },
        ],
      };
    }
  );
}
