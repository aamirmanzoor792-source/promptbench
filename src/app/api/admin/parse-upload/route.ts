import { NextResponse } from "next/server";
import ExcelJS from "exceljs";
import { createServerSupabase } from "@/lib/supabase/server";
import {
  normalizeCandidateRows,
  normalizeEvaluatorRows,
  parseDelimitedRecords,
} from "@/lib/admin/bulk-import";

function extractCellString(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value).trim();
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (typeof obj.text === "string") return obj.text.trim();
    if (typeof obj.hyperlink === "string") return obj.hyperlink.trim();
    if (Array.isArray(obj.richText)) {
      return obj.richText
        .map((part) => (typeof (part as { text?: string }).text === "string" ? (part as { text: string }).text : ""))
        .join("")
        .trim();
    }
    if ("result" in obj && obj.result !== undefined && obj.result !== null) {
      return String(obj.result).trim();
    }
  }
  return "";
}

export async function POST(request: Request) {
  const supabase = await createServerSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();

  if (profile?.role !== "admin") {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  try {
    const formData = await request.formData();
    const file = formData.get("file");
    const kindRaw = String(formData.get("kind") || "candidate").toLowerCase();
    const kind = kindRaw === "evaluator" ? "evaluator" : "candidate";

    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: "Please attach a CSV, Excel (.xlsx), TSV, or JSON file." },
        { status: 400 }
      );
    }

    const fileName = file.name || "upload.csv";
    const lowerName = fileName.toLowerCase();
    let rawRecords: Record<string, unknown>[] = [];

    if (
      lowerName.endsWith(".xlsx") ||
      file.type.includes("spreadsheetml")
    ) {
      const arrayBuf = await file.arrayBuffer();
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(arrayBuf);
      const sheet = workbook.worksheets[0];
      if (!sheet || sheet.rowCount < 2) {
        return NextResponse.json(
          { error: "The uploaded Excel sheet has no data rows." },
          { status: 400 }
        );
      }

      const headers: string[] = [];
      const headerRow = sheet.getRow(1);
      headerRow.eachCell({ includeEmpty: false }, (cell, colNum) => {
        headers[colNum] = extractCellString(cell.value);
      });

      for (let r = 2; r <= sheet.rowCount; r++) {
        const row = sheet.getRow(r);
        const rec: Record<string, unknown> = {};
        let hasAny = false;
        row.eachCell({ includeEmpty: false }, (cell, colNum) => {
          const key = headers[colNum];
          if (!key) return;
          const val = extractCellString(cell.value);
          if (val) {
            rec[key] = val;
            hasAny = true;
          }
        });
        if (hasAny) rawRecords.push(rec);
      }
    } else if (
      lowerName.endsWith(".json") ||
      file.type.includes("application/json")
    ) {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      if (Array.isArray(parsed)) {
        rawRecords = parsed.filter(
          (item): item is Record<string, unknown> =>
            typeof item === "object" && item !== null
        );
      } else if (typeof parsed === "object" && parsed !== null) {
        const obj = parsed as Record<string, unknown>;
        const arr =
          obj.rows ?? obj.candidates ?? obj.evaluators ?? obj.data ?? [];
        if (Array.isArray(arr)) {
          rawRecords = arr.filter(
            (item): item is Record<string, unknown> =>
              typeof item === "object" && item !== null
          );
        }
      }
    } else {
      const text = await file.text();
      rawRecords = parseDelimitedRecords(text);
    }

    if (kind === "evaluator") {
      const { rows, skippedCount } = normalizeEvaluatorRows(rawRecords);
      return NextResponse.json({
        kind,
        file_name: fileName,
        rows,
        skipped_count: skippedCount,
        total_parsed: rows.length,
      });
    }

    const { rows, skippedCount } = normalizeCandidateRows(rawRecords);
    return NextResponse.json({
      kind,
      file_name: fileName,
      rows,
      skipped_count: skippedCount,
      total_parsed: rows.length,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? `Failed to parse uploaded file: ${err.message}`
            : "Failed to parse uploaded file.",
      },
      { status: 400 }
    );
  }
}
