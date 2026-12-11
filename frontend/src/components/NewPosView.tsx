"use client";

import React, { useEffect, useState } from "react";
import {
  AlertCircle,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Edit3,
  Eye,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  FileUp,
  HelpCircle,
  Layers,
  Lock,
  Plus,
  RotateCcw,
  Ruler,
  ScanLine,
  ShieldCheck,
  Sparkles,
  Split,
  Trash2,
  UserPlus,
  Users,
  Wrench,
  X,
} from "lucide-react";
import type { CheckpointItem, PurchaseOrderItem, UserItem } from "@/lib/types";
import { ApiError, api, mediaUrl } from "@/lib/api";
import { formatMoney } from "@/lib/currency";

interface Props {
  pendingOrders: PurchaseOrderItem[];
  users: UserItem[];
  ownerId: number;
  isOwner?: boolean;
  onRefresh: () => void;
}

const PHASE_SPEC = [
  {
    id: "phase1",
    number: "Stage 1",
    title: "Order Confirmation",
    subtitle: "Runs immediately when this PO enters merchandising",
    trackKeys: ["intake"],
    keys: ["sales_confirmation"],
  },
  {
    id: "phase2_sampling",
    number: "Stage 2",
    title: "Early Sampling & Approvals (Day 1)",
    subtitle: "Starts on Day 1 using stock/sample fabric — enable optional Sample Fabric/Yarn below only for custom yarn-dyed or waffle fabrics",
    trackKeys: ["initial_sampling"],
    keys: [
      "sample_fabric_yarn",
      "fit_sample",
      "lab_dip",
      "artwork_cad",
      "strike_off",
      "trims_labels",
      "embroidery_approval",
      "washing_approval",
    ],
  },
  {
    id: "phase2_bulk",
    number: "Stage 3",
    title: "Bulk Fabric Readiness (Runs Alongside Sampling — Needed Before PPS)",
    subtitle: "Bulk yarn booking through bulk fabric in-house runs in parallel with Early Sampling so fabric is ready for Pre-Production Sample",
    trackKeys: ["fabric_prep"],
    keys: ["yarn_buy", "knitting_complete", "dyeing_complete", "fabric_inhouse"],
  },
  {
    id: "phase4_final",
    number: "Stage 4",
    title: "Pre-Production & Final Merchandising Samples (Up to Test Sample Sent)",
    subtitle: "Starts once Early Sampling & Bulk Fabric In-House are approved — merchandising ends cleanly at Test Sample Sent",
    trackKeys: ["pp_approval", "final_samples"],
    keys: ["pp_sample", "sizeset", "photo_sample", "ship_sample", "testing_sample", "nominated_lab_docs"],
  },
];

const STAGE_DEPENDENCY_HINT: Record<string, string> = {
  sales_confirmation: "Starts on PO approval",
  sample_fabric_yarn: "Optional · Only when custom yarn-dyed / waffle sample fabric must be procured before Fit",
  fit_sample: "Day 1 · Stitched base garment using stock/sample fabric (fit check)",
  lab_dip: "Day 1 · Dyed shade swatches (mark N/A for White)",
  artwork_cad: "Day 1 · Print / AOP CAD grading & placement sign-off",
  strike_off: "Day 1 · Print trial on fabric swatch",
  trims_labels: "Day 1 · Main label, care label & trims",
  embroidery_approval: "Day 1 · Embroidery / rhinestone swatch",
  washing_approval: "Day 1 · Acid / enzyme wash swatch",
  yarn_buy: "Runs alongside sampling · Bulk yarn booked at knitting mill",
  knitting_complete: "After Bulk Yarn Booked",
  dyeing_complete: "After Bulk Knitting + Lab Dips approved",
  fabric_inhouse: "After Bulk Dyeing Complete · Required before PP Sample",
  pp_sample: "Needs Early Sampling + Bulk Fabric In-House",
  sizeset: "After PP Sample · Full-size grading set before cutting",
  photo_sample: "After PP Sample · Buyer e-commerce photo size",
  ship_sample: "After PP Sample (PPS)",
  testing_sample: "After PPS · Final merchandising gate",
  nominated_lab_docs: "After PP Sample (PPS)",
};

const ENGINE_BADGE_MAP: Record<string, { label: string; isAi: boolean }> = {
  deterministic_kik_v2: { label: "KiK SAP Parser · No AI", isAi: false },
  deterministic_kik_v1: { label: "KiK SAP Parser · No AI", isAi: false },
  deterministic_lpp_v2: { label: "LPP PO Parser · No AI", isAi: false },
  deterministic_lpp_v1: { label: "LPP PO Parser · No AI", isAi: false },
  deterministic_woolworth_v2: { label: "Woolworth PO Parser · No AI", isAi: false },
  deterministic_woolworth_v1: { label: "Woolworth PO Parser · No AI", isAi: false },
  deterministic_kik_pdm_v1: { label: "KiK PDM Parser · No AI", isAi: false },
  deterministic_woolworth_artwork_v1: { label: "Woolworth Artwork Parser · No AI", isAi: false },
  deterministic_waveplm_multistyle_v1: { label: "WavePLM Multi-Style Parser · No AI", isAi: false },
  deterministic_lpp_sinsay_techpack_v1: { label: "LPP / Sinsay Tech Pack Parser · No AI", isAi: false },
  deterministic_ceo_excel_tracker_v1: { label: "CEO Excel Tracker Importer · No AI", isAi: false },
  universal_parser_v2: { label: "Offline Universal Parser · No AI", isAi: false },
  scanned_needs_ocr: { label: "Scanned PDF · Manual / Vision OCR", isAi: false },
};

function describeExtractionEngine(engine?: string): { label: string; isAi: boolean } | null {
  if (!engine) return null;
  if (ENGINE_BADGE_MAP[engine]) return ENGINE_BADGE_MAP[engine];
  if (engine.toLowerCase().startsWith("gemini")) {
    return { label: `Gemini AI (${engine.replace(/^gemini_/i, "")})`, isAi: true };
  }
  return { label: `${engine} · No AI`, isAi: false };
}

/**
 * Multi-style POs & WavePLM bundles store N×14 checkpoints on po.checkpoints (one chain per child style).
 * For the PO-level schedule editor, deduplicate strictly by stage_key so each merchandising step
 * appears ONCE (not 19 times!), preserving enabled state and any pre-filled buyer target date.
 */
function dedupePoCheckpoints(checkpoints: CheckpointItem[]): CheckpointItem[] {
  const byKey = new Map<string, CheckpointItem>();
  for (const cp of checkpoints) {
    const existing = byKey.get(cp.stage_key);
    if (!existing) {
      byKey.set(cp.stage_key, cp);
    } else {
      byKey.set(cp.stage_key, {
        ...existing,
        is_enabled: existing.is_enabled || cp.is_enabled,
        target_date: existing.target_date || cp.target_date,
        trigger_reason: existing.trigger_reason || cp.trigger_reason,
        sort_order: Math.min(existing.sort_order, cp.sort_order),
      });
    }
  }
  return Array.from(byKey.values()).sort((a, b) => a.sort_order - b.sort_order);
}

function getDocTypeBadge(po: PurchaseOrderItem): { label: string; cls: string; category: "po" | "tech_pack" } {
  if (po.document_type === "tracker_sheet") {
    return { label: "CEO EXCEL TRACKER", cls: "border border-[#99D5C9] bg-[#EBF7F4] text-[#17594A]", category: "po" };
  }
  if (po.document_type === "tech_pack") {
    return { label: "TECH PACK", cls: "border border-[#C7D2FE] bg-[#EEF2FF] text-[#3730A3]", category: "tech_pack" };
  }
  if (po.document_type === "artwork_pack") {
    return { label: "ARTWORK PACK", cls: "border border-[#F4CEB8] bg-[#FFF3EC] text-[#C25427]", category: "tech_pack" };
  }
  if (po.is_rfq || po.document_type === "rfq_inquiry") {
    return { label: "RfQ INQUIRY", cls: "border border-[#EED79A] bg-[#FEF9EC] text-[#9A6B12]", category: "tech_pack" };
  }
  if (po.document_type === "confirmed_pdm") {
    return { label: "CONFIRMED PO / PDM", cls: "border border-[#B8D7C4] bg-[#EDF3EE] text-[#2E5E42]", category: "po" };
  }
  return { label: "COMMERCIAL PO", cls: "border border-[#B8D7C4] bg-[#EDF3EE] text-[#2E5E42]", category: "po" };
}

function classifyAlertTag(w: { severity?: string; title: string; clause: string }): { label: string; cls: string } {
  const hay = `${w.title} ${w.clause}`.toLowerCase();
  if (hay.includes("sketch-only") || hay.includes("bom pending") || hay.includes("pending")) {
    return { label: "Spec / BOM Pending", cls: "bg-[#FEF9EC] text-[#9A6B12]" };
  }
  if (hay.includes("revision") || hay.includes("updated") || hay.includes("colorway")) {
    return { label: "PLM Revision", cls: "bg-[#EEF2FF] text-[#3730A3]" };
  }
  if (hay.includes("lead") || hay.includes("pull") || hay.includes("lab") || hay.includes("safety") || hay.includes("en-14682")) {
    return { label: "Safety / Lab Rule", cls: "bg-[#FFF3EC] text-[#C25427]" };
  }
  return { label: "Commercial Penalty", cls: "bg-[#FBF1F0] text-[#9E4742]" };
}

export default function NewPosView({ pendingOrders, users, ownerId, isOwner = true, onRefresh }: Props) {
  const [selectedPoId, setSelectedPoId] = useState<number | null>(pendingOrders[0]?.id ?? null);
  const [queueFilter, setQueueFilter] = useState<"all" | "po" | "tech_pack">("all");
  const [uploading, setUploading] = useState(false);
  const [importDatesOnUpload, setImportDatesOnUpload] = useState(true);
  const [selectedPendingIds, setSelectedPendingIds] = useState<number[]>([]);
  const [bulkDeletingPending, setBulkDeletingPending] = useState(false);
  const [showEmailMeta, setShowEmailMeta] = useState(false);
  const [showWorkflowGuide, setShowWorkflowGuide] = useState(false);
  const [showAllStylesPreview, setShowAllStylesPreview] = useState(false);
  const [emailSubject, setEmailSubject] = useState("");
  const [emailBody, setEmailBody] = useState("");
  const [editNumbersOpen, setEditNumbersOpen] = useState(false);
  const [showOptionalDrawer, setShowOptionalDrawer] = useState(false);
  const [banner, setBanner] = useState<{ text: string; kind: "ok" | "err" | "undo"; undoPoId?: number } | null>(null);

  // Inline "+ Add Merchandiser" drawer inside Step 2 (so CEO can add staff to a manager's team on the spot!)
  const [addStaffOpen, setAddStaffOpen] = useState(false);
  const [newStaffName, setNewStaffName] = useState("");
  const [newStaffEmail, setNewStaffEmail] = useState("");
  const [newStaffPhone, setNewStaffPhone] = useState("");
  const [newStaffManagerId, setNewStaffManagerId] = useState<number | "">("");
  const [addingStaff, setAddingStaff] = useState(false);
  const [addStaffErr, setAddStaffErr] = useState("");

  // Interactive preview modals inside Intake (before approval!)
  const [inspectStyleId, setInspectStyleId] = useState<number | null>(null);
  const [inspectStylePage, setInspectStylePage] = useState<number | null>(null);
  const [inspectVisionIdx, setInspectVisionIdx] = useState<number | null>(null);
  const [confirmRescanPoId, setConfirmRescanPoId] = useState<number | null>(null);
  const [splitManagerFilter, setSplitManagerFilter] = useState<number | "all">("all");

  // Custom Merchandising Stage builder state (e.g. insert after Step 7 -> becomes Step 8!)
  const [customFormOpen, setCustomFormOpen] = useState(false);
  const [customLabel, setCustomLabel] = useState("");
  const [customAfterKey, setCustomAfterKey] = useState("dyeing_complete");
  const [customDate, setCustomDate] = useState("");
  const [customReqPhoto, setCustomReqPhoto] = useState(true);
  const [customIsSample, setCustomIsSample] = useState(false);
  const [addingCustomStage, setAddingCustomStage] = useState(false);
  const [visionScanningPoId, setVisionScanningPoId] = useState<number | null>(null);

  // 3-Way Intake: Tech Pack / Artwork modal (Attach to Existing PO vs. Pre-PO Tech Pack)
  const [techPackModalOpen, setTechPackModalOpen] = useState(false);
  const [techPackMode, setTechPackMode] = useState<"attach_existing" | "pre_po">("attach_existing");
  const [allOrdersForAttach, setAllOrdersForAttach] = useState<PurchaseOrderItem[]>([]);
  const [attachTargetPoId, setAttachTargetPoId] = useState<number | "">("");
  const [linkingCommercial, setLinkingCommercial] = useState(false);
  const [suggestingPoDates, setSuggestingPoDates] = useState(false);

  const openTechPackModal = async () => {
    setTechPackModalOpen(true);
    try {
      const res = await api.listOrders();
      const nonTech = (res.orders || []).filter(
        (o) => o.status !== "archived" && o.document_type !== "tech_pack"
      );
      setAllOrdersForAttach(nonTech);
      if (nonTech.length > 0) {
        setAttachTargetPoId(nonTech[0].id);
        setTechPackMode("attach_existing");
      } else {
        setTechPackMode("pre_po");
      }
    } catch {
      setAllOrdersForAttach([]);
      setTechPackMode("pre_po");
    }
  };

  const handleAttachTechPackFile = async (file: File | null) => {
    if (!file) return;
    if (techPackMode === "pre_po" || !attachTargetPoId) {
      setTechPackModalOpen(false);
      await handleUpload(file);
      return;
    }
    setUploading(true);
    setBanner(null);
    try {
      const res = await api.linkTechPackToPo(Number(attachTargetPoId), file);
      setTechPackModalOpen(false);
      setBanner({
        kind: "ok",
        text: `Attached Tech Pack (${res.filename}) to PO ${res.order.po_number} — ${res.styles_updated} style(s) updated.`,
      });
      onRefresh();
    } catch (e) {
      setBanner({
        kind: "err",
        text: `Attach failed: ${String(e).replace(/^ApiError:\s*|^Error:\s*/i, "")}`,
      });
    } finally {
      setUploading(false);
    }
  };

  const handleLinkCommercialPo = async (po: PurchaseOrderItem, file: File | null) => {
    if (!file) return;
    setLinkingCommercial(true);
    setBanner(null);
    try {
      const res = await api.linkCommercialPoToTechPack(po.id, file);
      setBanner({
        kind: "ok",
        text: `Linked Commercial PO ${res.po_number} (${res.total_pieces.toLocaleString()} pcs) onto this Pre-PO Tech Pack.`,
      });
      onRefresh();
    } catch (e) {
      setBanner({
        kind: "err",
        text: `Link failed: ${String(e).replace(/^ApiError:\s*|^Error:\s*/i, "")}`,
      });
    } finally {
      setLinkingCommercial(false);
    }
  };

  const handleSuggestPoDates = async (po: PurchaseOrderItem) => {
    setSuggestingPoDates(true);
    setBanner(null);
    try {
      const d = getDraft(po);
      const res = await api.suggestPoDates(po.id);
      patchDraft(po, {
        clearImportedDates: false,
        dates: { ...d.dates, ...res.suggested_dates },
      });
      setBanner({
        kind: "ok",
        text: `Auto-filled recommended Tiruppur merchandising dates${res.earliest_shipment_date ? ` from handover ${res.earliest_shipment_date}` : ""} — review any date below before approving.`,
      });
    } catch (e) {
      setBanner({
        kind: "err",
        text: String(e).replace(/^ApiError:\s*|^Error:\s*/i, ""),
      });
    } finally {
      setSuggestingPoDates(false);
    }
  };

  const handleRunVisionOcr = async (po: PurchaseOrderItem) => {
    setConfirmRescanPoId(null);
    setVisionScanningPoId(po.id);
    setBanner(null);
    try {
      const res = await api.runVisionOcr(po.id);
      setBanner({
        kind: "ok",
        text: `${res.message} — click any extracted style or visual print card below to verify side-by-side.`,
      });
      onRefresh();
    } catch (e) {
      setBanner({
        kind: "err",
        text: String(e).replace(/^ApiError:\s*|^Error:\s*/i, ""),
      });
    } finally {
      setVisionScanningPoId(null);
    }
  };

  // Password-protected PDF modal
  const [lockedFile, setLockedFile] = useState<File | null>(null);
  const [pdfPassword, setPdfPassword] = useState("");
  const [pdfPassError, setPdfPassError] = useState("");

  useEffect(() => {
    if (pendingOrders.length > 0 && !pendingOrders.some((p) => p.id === selectedPoId)) {
      setSelectedPoId(pendingOrders[0].id);
    } else if (pendingOrders.length === 0) {
      setSelectedPoId(null);
    }
    setSelectedPendingIds((prev) => prev.filter((id) => pendingOrders.some((p) => p.id === id)));
  }, [pendingOrders, selectedPoId]);

  const managers = users.filter((u) => u.role === "manager" && u.active);
  const merchandisers = users.filter((u) => u.role === "merchandiser" && u.active);

  const [drafts, setDrafts] = useState<
    Record<
      number,
      {
        managerId: number | "";
        merchId: number | "";
        splitMode: boolean;
        splitMerchIds: number[];
        splitCounts: Record<number, number>;
        splitManagerMap: Record<number, number>;
        styleMerchMap: Record<number, number>;
        fabric: string;
        pieces: number;
        value: number;
        currency: string;
        shipDate: string;
        dates: Record<string, string>;
        optKeys: string[];
        clearImportedDates: boolean;
      }
    >
  >({});

  const buildBalancedCounts = (total: number, ids: number[]): Record<number, number> => {
    const counts: Record<number, number> = {};
    if (ids.length === 0) return counts;
    const base = Math.floor(total / ids.length);
    const rem = total % ids.length;
    ids.forEach((id, idx) => {
      // Distribute cleanly so e.g. 19 across 3 -> 6, 6, 7
      counts[id] = base + (idx >= ids.length - rem ? 1 : 0);
    });
    return counts;
  };

  const buildStyleMerchMapFromCounts = (
    styleIds: number[],
    ids: number[],
    counts: Record<number, number>,
    fallbackId: number
  ): Record<number, number> => {
    const out: Record<number, number> = {};
    let cursor = 0;
    for (const mid of ids) {
      const c = Math.max(0, Number(counts[mid] || 0));
      for (let i = 0; i < c && cursor < styleIds.length; i += 1) {
        out[styleIds[cursor]] = mid;
        cursor += 1;
      }
    }
    while (cursor < styleIds.length) {
      out[styleIds[cursor]] = ids[ids.length - 1] || fallbackId;
      cursor += 1;
    }
    return out;
  };

  const getDraft = (po: PurchaseOrderItem) => {
    if (drafts[po.id]) return drafts[po.id];
    const isMulti = (po.styles_preview || []).length > 1;
    const dates: Record<string, string> = {};
    const optKeys: string[] = [];
    for (const cp of dedupePoCheckpoints(po.checkpoints)) {
      // For multi-style imports, each style holds its own per-style dates from the sheet;
      // leave PO-level fallback input empty unless the owner types an explicit fill-in date.
      dates[cp.stage_key] = isMulti ? "" : cp.target_date ? cp.target_date.slice(0, 10) : "";
      if (cp.is_optional && cp.is_enabled && !optKeys.includes(cp.stage_key)) {
        optKeys.push(cp.stage_key);
      }
    }
    const defaultMerchId = po.assigned_merchandiser_id || (merchandisers[0]?.id ?? "");
    const stIds = (po.styles_preview || []).map((s) => s.id);
    const initSplitIds = merchandisers.slice(0, Math.min(3, merchandisers.length)).map((m) => m.id);
    const initCounts = buildBalancedCounts(stIds.length, initSplitIds);
    const initStyleMap: Record<number, number> = {};
    if (defaultMerchId) {
      for (const sid of stIds) initStyleMap[sid] = Number(defaultMerchId);
    }
    const initSplitMgrMap: Record<number, number> = {};
    for (const m of merchandisers) {
      if (m.manager_id) initSplitMgrMap[m.id] = m.manager_id;
      else if (managers[0]) initSplitMgrMap[m.id] = managers[0].id;
    }
    return {
      managerId: po.assigned_manager_id || (managers[0]?.id ?? ""),
      merchId: defaultMerchId,
      splitMode: false,
      splitMerchIds: initSplitIds,
      splitCounts: initCounts,
      splitManagerMap: initSplitMgrMap,
      styleMerchMap: initStyleMap,
      fabric: po.fabric_description,
      pieces: po.total_pieces,
      value: po.total_value,
      currency: po.currency || "USD",
      shipDate: po.earliest_shipment_date ? po.earliest_shipment_date.slice(0, 10) : "",
      dates,
      optKeys,
      clearImportedDates: false,
    };
  };

  const patchDraft = (po: PurchaseOrderItem, patch: Partial<ReturnType<typeof getDraft>>) => {
    setDrafts((prev) => ({ ...prev, [po.id]: { ...getDraft(po), ...patch } }));
  };

  const handleUpload = async (file: File | null, pwd = "") => {
    if (!file) return;
    setUploading(true);
    setBanner(null);
    setPdfPassError("");
    try {
      const res = await api.uploadPo(file, emailSubject, emailBody, pwd, importDatesOnUpload);
      setLockedFile(null);
      setPdfPassword("");
      const dateNote = !importDatesOnUpload ? " · Sheet dates skipped (blank for fresh planning)." : ".";
      setBanner({
        kind: res.needs_ocr ? "err" : "ok",
        text: res.needs_ocr
          ? `Scanned image-only PDF uploaded (${res.order.source_filename}) — 0 selectable text detected. Enter figures manually below or configure a Gemini API key.`
          : res.is_revision
          ? `Revision detected for ${res.order.buyer_name} (${res.order.po_number}) — styles & sub-POs updated and staff notified.`
          : `Extracted ${res.order.buyer_name} (${res.order.po_number} · ${res.order.styles_count} style(s) · ${res.order.total_pieces.toLocaleString()} pcs)${
              res.pdf_repaired ? " — broken PDF automatically repaired." : dateNote
            }`,
      });
      setSelectedPoId(res.order.id);
      setEmailSubject("");
      setEmailBody("");
      onRefresh();
    } catch (e) {
      if (e instanceof ApiError && (e.code === "PDF_PASSWORD_REQUIRED" || e.code === "PDF_PASSWORD_INVALID")) {
        setLockedFile(file);
        setPdfPassError(e.code === "PDF_PASSWORD_INVALID" ? e.message : "");
      } else {
        setBanner({ kind: "err", text: `Upload failed: ${String(e).replace(/^ApiError:\s*|^Error:\s*/i, "")}` });
      }
    } finally {
      setUploading(false);
    }
  };

  const handleBulkDeletePending = async () => {
    if (selectedPendingIds.length === 0) return;
    setBulkDeletingPending(true);
    setBanner(null);
    try {
      const res = await api.bulkOrdersAction({
        po_ids: selectedPendingIds,
        action: "delete",
        permanent: true,
      });
      setSelectedPendingIds([]);
      setBanner({
        kind: "ok",
        text: `Permanently deleted ${res.affected} pending order${res.affected === 1 ? "" : "s"} — you can re-upload their files fresh anytime.`,
      });
      onRefresh();
    } catch (e) {
      setBanner({ kind: "err", text: String(e).replace(/^ApiError:\s*|^Error:\s*/i, "") });
    } finally {
      setBulkDeletingPending(false);
    }
  };

  const openAddStaffDrawer = (defaultMgrId: number | "") => {
    setNewStaffManagerId(defaultMgrId || (managers[0]?.id ?? ""));
    setNewStaffName("");
    setNewStaffEmail("");
    setNewStaffPhone("");
    setAddStaffErr("");
    setAddStaffOpen(true);
  };

  const handleCreateInlineMerchandiser = async (po: PurchaseOrderItem) => {
    const cleanName = newStaffName.trim();
    if (!cleanName) {
      setAddStaffErr("Please enter the merchandiser's full name.");
      return;
    }
    const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, ".").replace(/^\.+|\.+$/g, "") || "staff";
    const cleanEmail = newStaffEmail.trim() || `${slug}@wiintrackexports.com`;
    const cleanPhone = newStaffPhone.trim() || "+91 98422 00000";
    const mgrId = newStaffManagerId ? Number(newStaffManagerId) : (managers[0]?.id ?? null);

    setAddingStaff(true);
    setAddStaffErr("");
    try {
      const created = await api.hireMember({
        name: cleanName,
        email: cleanEmail,
        phone: cleanPhone,
        whatsapp_number: cleanPhone,
        role: "merchandiser",
        manager_id: mgrId,
        platform: "android",
      });
      const d = getDraft(po);
      const stIds = (po.styles_preview || []).map((s) => s.id);
      if (d.splitMode && stIds.length > 1) {
        const nextIds = d.splitMerchIds.includes(created.id) ? d.splitMerchIds : [...d.splitMerchIds, created.id];
        const nextCounts = buildBalancedCounts(stIds.length, nextIds);
        const nextMap = buildStyleMerchMapFromCounts(stIds, nextIds, nextCounts, nextIds[0]);
        patchDraft(po, {
          splitMerchIds: nextIds,
          splitCounts: nextCounts,
          splitManagerMap: { ...(d.splitManagerMap || {}), [created.id]: mgrId || managers[0]?.id || 0 },
          styleMerchMap: nextMap,
        });
      } else {
        patchDraft(po, {
          merchId: created.id,
          managerId: mgrId || d.managerId,
        });
      }
      const mgrName = managers.find((m) => m.id === mgrId)?.name || "Team";
      setAddStaffOpen(false);
      setNewStaffName("");
      setNewStaffEmail("");
      setNewStaffPhone("");
      setBanner({
        kind: "ok",
        text: `Added ${created.name} under ${mgrName} (login: ${created.email} · password: wintrack2026) and selected them for this PO.`,
      });
      onRefresh();
    } catch (e) {
      setAddStaffErr(String(e).replace(/^ApiError:\s*|^Error:\s*/i, ""));
    } finally {
      setAddingStaff(false);
    }
  };

  const handleApprove = async (po: PurchaseOrderItem) => {
    try {
      const d = getDraft(po);
      const isMultiStyle = (po.styles_preview || []).length > 1;
      const styleAssignments: Record<number, { assigned_merchandiser_id?: number | null; assigned_manager_id?: number | null }> = {};
      if (d.splitMode && isMultiStyle) {
        for (const st of po.styles_preview || []) {
          const mid = d.styleMerchMap[st.id] || (d.merchId ? Number(d.merchId) : null);
          const mObj = merchandisers.find((m) => m.id === mid);
          const chosenMgrId =
            (mid && d.splitManagerMap?.[mid]) ||
            mObj?.manager_id ||
            (d.managerId ? Number(d.managerId) : null);
          styleAssignments[st.id] = {
            assigned_merchandiser_id: mid,
            assigned_manager_id: chosenMgrId,
          };
        }
      }
      await api.verifyPo(po.id, {
        assigned_manager_id: d.managerId ? Number(d.managerId) : null,
        assigned_merchandiser_id: d.merchId ? Number(d.merchId) : null,
        style_assignments: Object.keys(styleAssignments).length > 0 ? styleAssignments : undefined,
        fabric_description: isMultiStyle ? undefined : d.fabric,
        earliest_shipment_date: d.shipDate || null,
        total_pieces: d.pieces,
        total_value: d.value,
        currency: d.currency,
        enabled_checkpoint_keys: d.optKeys,
        checkpoint_target_dates: d.clearImportedDates ? {} : d.dates,
        preserve_per_style_dates: isMultiStyle && !d.clearImportedDates,
        clear_imported_dates: Boolean(d.clearImportedDates),
        require_dates_mode: d.clearImportedDates ? "merchandiser_plan_24h" : "strict",
        verified_by_id: ownerId,
      });
      const distinctCount = d.splitMode
        ? new Set(Object.values(styleAssignments).map((v) => v.assigned_merchandiser_id).filter(Boolean)).size
        : 1;
      setBanner({
        kind: "ok",
        text: `Approved ${po.buyer_name} (${po.po_number}) — ${po.styles_count} style(s) distributed across ${distinctCount} merchandiser${distinctCount === 1 ? "" : "s"}${
          d.clearImportedDates ? " with blank schedules ready for fresh dates" : ""
        }, now live in Styles & synced to Excel.`,
      });
      onRefresh();
    } catch (e) {
      setBanner({ kind: "err", text: String(e).replace(/^ApiError:\s*|^Error:\s*/i, "") });
    }
  };

  const handleDiscard = async (po: PurchaseOrderItem, permanent = false) => {
    await api.deletePo(po.id, permanent);
    setBanner(
      permanent
        ? {
            kind: "ok",
            text: `Permanently deleted ${po.buyer_name} (${po.po_number}) — you can re-upload its PDF fresh anytime.`,
          }
        : {
            kind: "undo",
            text: `Removed ${po.buyer_name} (${po.po_number}).`,
            undoPoId: po.id,
          }
    );
    onRefresh();
  };

  const filteredPendingOrders = pendingOrders.filter((po) => {
    if (queueFilter === "all") return true;
    return getDocTypeBadge(po).category === queueFilter;
  });
  const poCount = pendingOrders.filter((po) => getDocTypeBadge(po).category === "po").length;
  const tpCount = pendingOrders.filter((po) => getDocTypeBadge(po).category === "tech_pack").length;
  const activePo =
    filteredPendingOrders.find((p) => p.id === selectedPoId) ||
    filteredPendingOrders[0] ||
    pendingOrders.find((p) => p.id === selectedPoId) ||
    pendingOrders[0] ||
    null;

  const handleAddCustomStage = async (po: PurchaseOrderItem) => {
    if (!customLabel.trim()) {
      setBanner({ kind: "err", text: "Enter a name for the custom merchandising stage." });
      return;
    }
    setAddingCustomStage(true);
    try {
      const res = await api.addCustomPoStage(po.id, {
        stage_label: customLabel.trim(),
        after_stage_key: customAfterKey,
        target_date: customDate || null,
        requires_photo: customReqPhoto,
        is_sample_stage: customIsSample,
      });
      const d = getDraft(po);
      patchDraft(po, {
        optKeys: Array.from(new Set([...d.optKeys, res.stage_key])),
        dates: { ...d.dates, [res.stage_key]: customDate || "" },
      });
      setCustomLabel("");
      setCustomDate("");
      setCustomFormOpen(false);
      setBanner({ kind: "ok", text: `Added custom stage '${customLabel.trim()}' cleanly into the merchandising schedule.` });
      onRefresh();
    } catch (e) {
      setBanner({ kind: "err", text: String(e).replace(/^ApiError:\s*|^Error:\s*/i, "") });
    } finally {
      setAddingCustomStage(false);
    }
  };

  const handleRemoveCustomStage = async (po: PurchaseOrderItem, cp: CheckpointItem) => {
    if (cp.stage_key.startsWith("custom_")) {
      try {
        await api.removeCustomPoStage(po.id, cp.stage_key);
        const d = getDraft(po);
        patchDraft(po, { optKeys: d.optKeys.filter((k) => k !== cp.stage_key) });
        setBanner({ kind: "ok", text: `Removed custom stage '${cp.stage_label}'.` });
        onRefresh();
      } catch (e) {
        setBanner({ kind: "err", text: String(e).replace(/^ApiError:\s*|^Error:\s*/i, "") });
      }
    } else {
      const d = getDraft(po);
      patchDraft(po, { optKeys: d.optKeys.filter((k) => k !== cp.stage_key) });
    }
  };

  const renderStageRow = (
    po: PurchaseOrderItem,
    cp: CheckpointItem,
    stepNumber: number,
    perStyleFilledCount?: number,
    totalStylesCount?: number
  ) => {
    const d = getDraft(po);
    const isMulti = (totalStylesCount || 1) > 1;
    const hasPrintedDate = Boolean(cp.target_date) || (perStyleFilledCount || 0) > 0;
    const isCustom = cp.stage_key.startsWith("custom_");
    return (
      <div
        key={cp.id}
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E6E2D8] bg-white px-3.5 py-2.5 text-xs"
      >
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#FBF1EC] text-[11px] font-bold text-[#C96442] tabular-nums">
            {stepNumber}
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold text-[#141413]">{cp.stage_label}</span>
              {isCustom ? (
                <span className="rounded bg-[#FFF4EE] px-1.5 py-0.5 text-[10px] font-semibold text-[#C25427]">
                  Custom stage
                </span>
              ) : cp.is_optional ? (
                <span className="rounded bg-[#F4F2EC] px-1.5 py-0.5 text-[10px] font-medium text-[#6B6860]">
                  Optional
                </span>
              ) : null}
              {!d.clearImportedDates && isMulti && typeof perStyleFilledCount === "number" && perStyleFilledCount > 0 && (
                <span className="rounded-full bg-[#EDF3EE] px-2 py-0.5 text-[10px] font-semibold text-[#2E5E42] tabular-nums">
                  {perStyleFilledCount}/{totalStylesCount} styles from sheet
                </span>
              )}
            </div>
            <div className="mt-0.5 text-[11px] text-[#8A857C]">
              {isCustom
                ? cp.trigger_reason || "Custom merchandising step"
                : STAGE_DEPENDENCY_HINT[cp.stage_key] || "Sequential step"}
              {d.clearImportedDates ? (
                <span className="ml-1.5 font-semibold text-[#C25427]">· Starts blank on approval</span>
              ) : hasPrintedDate ? (
                <span className="ml-1.5 font-semibold text-[#3F6951]">
                  · {isMulti ? "Per-style dates kept" : "Date set"}
                </span>
              ) : (
                <span className="ml-1.5">· Empty (staff can fill)</span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {d.clearImportedDates ? (
            <span className="rounded-lg border border-dashed border-[#EAC5B2] bg-[#FFF8F4] px-2.5 py-1.5 text-[11px] font-medium text-[#A84820]">
              Blank (set per style)
            </span>
          ) : (
            <input
              type="date"
              value={d.dates[cp.stage_key] || ""}
              title={
                isMulti
                  ? "Optional fallback date — only fills styles that don't already have a date from the sheet"
                  : "Planned target date"
              }
              onChange={(e) => patchDraft(po, { dates: { ...d.dates, [cp.stage_key]: e.target.value } })}
              className="rounded-lg border border-[#E6E2D8] bg-[#FAF9F5] px-2.5 py-1.5 text-xs font-medium text-[#141413] outline-none focus:border-[#C96442]"
            />
          )}
          {cp.is_optional && (
            <button
              type="button"
              title={isCustom ? "Delete custom stage" : "Disable optional stage"}
              onClick={() => handleRemoveCustomStage(po, cp)}
              className="rounded-lg p-1 text-[#A39E95] hover:bg-[#FBF1F0] hover:text-[#9E4742]"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* Header + Compact Upload Action */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-[26px] font-semibold tracking-[-0.025em] text-[#161514]">PO, Tech Pack &amp; Tracker Intake</h1>
          <p className="mt-0.5 text-xs text-[#8C8880]">
            Upload buyer POs, Tech Packs (LPP/Sinsay, KiK PDM, WavePLM), Woolworth Artwork sheets, or your CEO Excel Tracker (.xlsx) with embedded garment photos.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowWorkflowGuide((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#ECEAE4] bg-white px-3 py-2 text-xs font-medium text-[#5B5852] shadow-[0_1px_2px_rgba(0,0,0,0.02)] hover:border-[#DC5F30]/50 hover:text-[#161514]"
          >
            <HelpCircle className="h-3.5 w-3.5 text-[#DC5F30]" />
            How PO &amp; Tech Pack work
          </button>
          <button
            type="button"
            onClick={() => setShowEmailMeta(!showEmailMeta)}
            className="rounded-xl border border-[#ECEAE4] bg-white px-3.5 py-2 text-xs font-medium text-[#5B5852] shadow-[0_1px_2px_rgba(0,0,0,0.02)] hover:border-[#DC5F30]/50 hover:text-[#161514]"
          >
            {showEmailMeta ? "Hide Email Notes" : "+ Email Notes"}
          </button>
          <label
            title="Uncheck if dates in the uploaded Excel/PO sheet are wrong or outdated and you want all milestone dates left blank for fresh planning."
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
              importDatesOnUpload
                ? "border-[#B8D7C4] bg-[#EDF3EE] text-[#2E5E42]"
                : "border-[#EAC5B2] bg-[#FFF4EE] text-[#A84820]"
            }`}
          >
            <input
              type="checkbox"
              checked={importDatesOnUpload}
              onChange={(e) => setImportDatesOnUpload(e.target.checked)}
              className="h-3.5 w-3.5 accent-[#3F6951]"
            />
            <Calendar className="h-3.5 w-3.5" />
            <span>{importDatesOnUpload ? "Import dates from sheet" : "Skip sheet dates (blank)"}</span>
          </label>
          {/* 3 Clear Intake Actions: Commercial PO · Excel Tracker · Tech Pack / Artwork */}
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-gradient-to-b from-[#EE7845] to-[#CE5224] px-3.5 py-2 text-xs font-semibold text-white shadow-[0_4px_12px_rgba(220,95,48,0.26)] transition hover:brightness-105">
            <FileUp className="h-3.5 w-3.5" />
            {uploading ? "Extracting..." : "Upload Commercial PO"}
            <input
              type="file"
              accept=".pdf"
              disabled={uploading}
              className="hidden"
              onChange={(e) => {
                handleUpload(e.target.files?.[0] || null);
                e.target.value = "";
              }}
            />
          </label>
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[#B8D7C4] bg-[#EDF5F0] px-3.5 py-2 text-xs font-semibold text-[#23563B] shadow-2xs transition hover:bg-[#E0EFE6]">
            <FileSpreadsheet className="h-3.5 w-3.5" />
            Import Excel Tracker
            <input
              type="file"
              accept=".xlsx,.xlsm,.csv"
              disabled={uploading}
              className="hidden"
              onChange={(e) => {
                handleUpload(e.target.files?.[0] || null);
                e.target.value = "";
              }}
            />
          </label>
          <button
            type="button"
            disabled={uploading}
            onClick={openTechPackModal}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#C7D2FE] bg-[#EEF2FF] px-3.5 py-2 text-xs font-semibold text-[#3730A3] shadow-2xs transition hover:bg-[#E0E7FF]"
          >
            <FileText className="h-3.5 w-3.5" />
            Upload Tech Pack / Artwork
          </button>
        </div>
      </div>

      {/* Tech Pack / Artwork Upload Chooser Modal */}
      {techPackModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#141413]/45 p-4 backdrop-blur-xs"
          onClick={() => setTechPackModalOpen(false)}
        >
          <div
            className="wt-card w-full max-w-lg space-y-4 p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-lg font-bold text-[#161514]">Upload Tech Pack or Artwork Pack</h2>
                <p className="mt-0.5 text-xs text-[#64615B]">
                  Choose whether this Tech Pack belongs to an existing Commercial PO or is arriving early before the buyer PO.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTechPackModalOpen(false)}
                className="rounded-xl border border-[#E6E2D8] bg-white p-1.5 text-[#5B5852] hover:text-[#161514]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setTechPackMode("attach_existing")}
                className={`rounded-2xl border p-3.5 text-left transition ${
                  techPackMode === "attach_existing"
                    ? "border-[#DC5F30] bg-[#FFF5EF] ring-1 ring-[#DC5F30]/30"
                    : "border-[#E6E2D8] bg-white/80 hover:bg-white"
                }`}
              >
                <div className="text-xs font-bold text-[#161514]">1. Attach to Existing PO</div>
                <p className="mt-1 text-[11px] leading-relaxed text-[#64615B]">
                  Links garment flats, measurements, prints &amp; trims directly onto an existing Commercial PO.
                </p>
              </button>

              <button
                type="button"
                onClick={() => setTechPackMode("pre_po")}
                className={`rounded-2xl border p-3.5 text-left transition ${
                  techPackMode === "pre_po"
                    ? "border-[#4338CA] bg-[#EEF2FF] ring-1 ring-[#4338CA]/30"
                    : "border-[#E6E2D8] bg-white/80 hover:bg-white"
                }`}
              >
                <div className="text-xs font-bold text-[#161514]">2. Pre-PO Tech Pack (Early Sampling)</div>
                <p className="mt-1 text-[11px] leading-relaxed text-[#64615B]">
                  Starts Fit / Lab Dip / Strike-Off tracking before prices arrive (requires dates to activate; link Commercial PO later in 1 click).
                </p>
              </button>
            </div>

            {techPackMode === "attach_existing" && (
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-[#5B5852]">Select Target Commercial PO</label>
                {allOrdersForAttach.length > 0 ? (
                  <select
                    value={attachTargetPoId}
                    onChange={(e) => setAttachTargetPoId(Number(e.target.value))}
                    className="w-full rounded-xl border border-[#E6E2D8] bg-white px-3 py-2 text-xs font-semibold text-[#161514] outline-none focus:border-[#DC5F30]"
                  >
                    {allOrdersForAttach.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.buyer_name} · PO {o.po_number} ({o.styles_count} styles · {o.status === "pending_verification" ? "Pending" : "Active"})
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="rounded-xl border border-dashed border-[#DFDCD4] p-3 text-xs text-[#8C8880]">
                    No commercial POs available yet — switch to Pre-PO Tech Pack.
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setTechPackModalOpen(false)}
                className="rounded-xl border border-[#E6E2D8] bg-white px-4 py-2 text-xs font-semibold text-[#5B5852]"
              >
                Cancel
              </button>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-[#161514] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#2C2A27]">
                <FileUp className="h-3.5 w-3.5" />
                {techPackMode === "attach_existing" ? "Choose Tech Pack PDF & Attach" : "Choose Pre-PO Tech Pack PDF"}
                <input
                  type="file"
                  accept=".pdf"
                  disabled={uploading || (techPackMode === "attach_existing" && !attachTargetPoId)}
                  className="hidden"
                  onChange={(e) => {
                    handleAttachTechPackFile(e.target.files?.[0] || null);
                    e.target.value = "";
                  }}
                />
              </label>
            </div>
          </div>
        </div>
      )}

      {showWorkflowGuide && (
        <div className="grid grid-cols-1 gap-3 rounded-2xl border border-[#EAD4C8] bg-[#FFF8F4] p-4 text-xs sm:grid-cols-2">
          <div className="rounded-xl border border-[#F2E2D8] bg-white p-3.5">
            <div className="font-semibold text-[#C84E21]">Path 1 · Commercial PO First, Tech Pack Later</div>
            <p className="mt-1 leading-relaxed text-[#5B5852]">
              Upload the buyer&apos;s <strong>Commercial PO PDF</strong> here to extract quantities, prices, splits &amp; handover dates and approve it into <strong>Styles</strong>. When the Tech Pack / PDM / Artwork arrives later, open that Style and click <strong>Attach Tech Pack</strong> (or upload a Woolworth Artwork PDF here to auto-link by order number).
            </p>
          </div>
          <div className="rounded-xl border border-[#F2E2D8] bg-white p-3.5">
            <div className="font-semibold text-[#C84E21]">Path 2 · Tech Pack / PDM Before PO Arrives</div>
            <p className="mt-1 leading-relaxed text-[#5B5852]">
              Upload a standalone <strong>Tech Pack, WavePLM bundle, or KiK RfQ</strong> here even before prices/PO arrive. Wiintrack extracts all styles, garment flats, fabrics, trims BOM &amp; compliance rules so staff can start Fit Samples / Lab Dips / Strike-Offs right away without inflating Order Book revenue.
            </p>
          </div>
        </div>
      )}

      {showEmailMeta && (
        <div className="grid grid-cols-1 gap-2.5 rounded-2xl border border-[#E6E2D8] bg-white p-4 sm:grid-cols-2">
          <input
            value={emailSubject}
            onChange={(e) => setEmailSubject(e.target.value)}
            placeholder="Optional: Email subject line"
            className="rounded-xl border border-[#E6E2D8] bg-[#FAF9F5] px-3 py-2 text-xs outline-none focus:border-[#C96442]"
          />
          <input
            value={emailBody}
            onChange={(e) => setEmailBody(e.target.value)}
            placeholder="Optional: Notes from email body"
            className="rounded-xl border border-[#E6E2D8] bg-[#FAF9F5] px-3 py-2 text-xs outline-none focus:border-[#C96442]"
          />
        </div>
      )}

      {banner && (
        <div
          className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs font-semibold ${
            banner.kind === "err"
              ? "border-[#9E4742]/30 bg-[#FBF1F0] text-[#9E4742]"
              : banner.kind === "undo"
              ? "border-[#EAD4C8] bg-[#FBF1EC] text-[#C96442]"
              : "border-[#3F6951]/25 bg-[#EDF3EE] text-[#3F6951]"
          }`}
        >
          <span>{banner.text}</span>
          {banner.undoPoId && (
            <button
              onClick={async () => {
                await api.restorePo(banner.undoPoId!);
                setBanner({ kind: "ok", text: "PO restored cleanly." });
                onRefresh();
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-[#C96442] px-3 py-1 text-white hover:bg-[#B55333]"
            >
              <RotateCcw className="h-3 w-3" /> Undo
            </button>
          )}
        </div>
      )}

      {pendingOrders.length === 0 ? (
        <div className="rounded-2xl border border-[#E6E2D8] bg-white p-12 text-center text-sm text-[#6B6860]">
          All incoming POs have been reviewed and activated. Upload a buyer PDF or Excel PO above to test intake.
        </div>
      ) : (
        <>
          {/* Clean Horizontal Queue Selector with Commercial PO vs Tech Pack Filter & Multi-Select Bulk Actions */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="text-xs font-semibold uppercase tracking-wider text-[#6B6860]">
                  Awaiting Owner Approval ({pendingOrders.length}) — Commercial POs &amp; Tech Packs
                </div>
                {isOwner && filteredPendingOrders.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const visibleIds = filteredPendingOrders.map((p) => p.id);
                      const allVisibleSelected = visibleIds.every((id) => selectedPendingIds.includes(id));
                      setSelectedPendingIds(allVisibleSelected ? [] : visibleIds);
                    }}
                    className="rounded-lg border border-[#E6E2D8] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#5B5852] transition hover:border-[#DC5F30] hover:text-[#DC5F30]"
                  >
                    {filteredPendingOrders.every((p) => selectedPendingIds.includes(p.id))
                      ? "Clear Selection"
                      : `Select All (${filteredPendingOrders.length})`}
                  </button>
                )}
              </div>
              <div className="inline-flex rounded-xl border border-[#ECEAE4] bg-white/85 p-1 text-[11px] font-semibold backdrop-blur-md">
                <button
                  type="button"
                  onClick={() => setQueueFilter("all")}
                  className={`rounded-lg px-3 py-1 transition ${
                    queueFilter === "all" ? "bg-[#161514] text-white" : "text-[#64615B] hover:text-[#161514]"
                  }`}
                >
                  All ({pendingOrders.length})
                </button>
                <button
                  type="button"
                  onClick={() => setQueueFilter("po")}
                  className={`rounded-lg px-3 py-1 transition ${
                    queueFilter === "po" ? "bg-[#3F6951] text-white" : "text-[#64615B] hover:text-[#161514]"
                  }`}
                >
                  Commercial POs ({poCount})
                </button>
                <button
                  type="button"
                  onClick={() => setQueueFilter("tech_pack")}
                  className={`rounded-lg px-3 py-1 transition ${
                    queueFilter === "tech_pack" ? "bg-[#4338CA] text-white" : "text-[#64615B] hover:text-[#161514]"
                  }`}
                >
                  Tech Packs &amp; Artwork ({tpCount})
                </button>
              </div>
            </div>

            {isOwner && selectedPendingIds.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#E7C7C4] bg-[#FBF1F0] px-4 py-2.5 text-xs">
                <div className="flex items-center gap-2 font-semibold text-[#9E4742]">
                  <span>
                    {selectedPendingIds.length} pending order{selectedPendingIds.length === 1 ? "" : "s"} selected
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedPendingIds([])}
                    className="rounded-lg border border-[#E7C7C4] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#5B5852] hover:text-[#161514]"
                  >
                    Clear
                  </button>
                </div>
                <button
                  type="button"
                  disabled={bulkDeletingPending}
                  onClick={handleBulkDeletePending}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#9E4742] px-3.5 py-1.5 font-semibold text-white transition hover:bg-[#863834] disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {bulkDeletingPending
                    ? "Deleting..."
                    : `Delete Selected (${selectedPendingIds.length})`}
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {filteredPendingOrders.map((po) => {
                const isSelected = activePo?.id === po.id;
                const isChecked = selectedPendingIds.includes(po.id);
                const docBadge = getDocTypeBadge(po);
                return (
                  <div
                    key={po.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      setSelectedPoId(po.id);
                      setEditNumbersOpen(Boolean(po.needs_ocr));
                      setShowOptionalDrawer(false);
                      setInspectStyleId(null);
                      setInspectVisionIdx(null);
                      setConfirmRescanPoId(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedPoId(po.id);
                      }
                    }}
                    className={`cursor-pointer rounded-2xl border p-4 text-left transition backdrop-blur-md ${
                      isChecked
                        ? "border-[#9E4742]/60 bg-[#FBF1F0]/45 ring-1 ring-[#9E4742]/25"
                        : isSelected
                        ? "border-[#C96442] bg-white/95 shadow-[0_6px_20px_rgba(201,100,66,0.12)] ring-1 ring-[#C96442]/30"
                        : "border-[#E6E2D8] bg-white/70 hover:border-[#C96442]/50 hover:bg-white"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10px]">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {isOwner && (
                          <input
                            type="checkbox"
                            checked={isChecked}
                            title="Select for bulk delete"
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => {
                              e.stopPropagation();
                              setSelectedPendingIds((prev) =>
                                prev.includes(po.id) ? prev.filter((id) => id !== po.id) : [...prev, po.id]
                              );
                            }}
                            className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-[#C96442]"
                          />
                        )}
                        <span className={`shrink-0 rounded-full px-2 py-0.5 font-bold tracking-wide ${docBadge.cls}`}>
                          {docBadge.label}
                        </span>
                        <span className="truncate font-semibold uppercase tracking-wider text-[#C96442]">{po.buyer_name}</span>
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 font-semibold ${
                          po.document_type === "tech_pack" || po.document_type === "artwork_pack"
                            ? "bg-[#EEF2FF] text-[#3730A3]"
                            : po.all_math_passed
                            ? "bg-[#EDF3EE] text-[#3F6951]"
                            : "bg-[#FBF1F0] text-[#9E4742]"
                        }`}
                      >
                        {po.document_type === "tech_pack"
                          ? "Tech Pack · PO Pending"
                          : po.document_type === "artwork_pack"
                          ? "Artwork Ready"
                          : po.all_math_passed
                          ? "Checks OK"
                          : "Review"}
                      </span>
                    </div>
                    <div className="mt-1.5 truncate font-serif text-base font-semibold text-[#141413]">{po.style_name}</div>
                    <div className="mt-1.5 flex items-center justify-between text-xs text-[#57534E] tabular-nums">
                      <span>
                        {po.total_pieces > 0
                          ? `${po.total_pieces.toLocaleString()} pcs · ${formatMoney(po.total_value, po.currency)}`
                          : `${po.styles_count} style${po.styles_count === 1 ? "" : "s"} · ${
                              po.document_type === "tech_pack"
                                ? "Tech Pack (PO pending)"
                                : po.document_type === "artwork_pack"
                                ? "Artwork Pack"
                                : "RfQ Inquiry"
                            }`}
                      </span>
                      <span className="text-[11px] font-medium text-[#9E4742]">
                        {po.penalty_warnings.length} {docBadge.category === "tech_pack" ? "alert" : "flag"}
                        {po.penalty_warnings.length === 1 ? "" : "s"}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Selected PO — Clean 3-Section Structured Review Sheet */}
          {activePo && (() => {
            const d = getDraft(activePo);
            const uniqueCps = dedupePoCheckpoints(activePo.checkpoints);
            const isStageEnabled = (cp: CheckpointItem) => !cp.is_optional || d.optKeys.includes(cp.stage_key);
            const disabledOptional = uniqueCps.filter(
              (c) => c.stage_key !== "po_received" && c.is_optional && !d.optKeys.includes(c.stage_key)
            );
            const isNonCommercialDoc =
              activePo.document_type === "tech_pack" ||
              activePo.document_type === "artwork_pack" ||
              Boolean(activePo.is_rfq);
            const stylesPreview = activePo.styles_preview || [];
            const visibleStylesPreview = showAllStylesPreview ? stylesPreview : stylesPreview.slice(0, 6);
            let runningStepNo = 0;

            return (
              <div className="wt-card space-y-6 p-6">
                {/* PO Header */}
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#EFECE4] pb-5">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      {(() => {
                        const db = getDocTypeBadge(activePo);
                        return (
                          <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold tracking-wide ${db.cls}`}>
                            {db.label}
                          </span>
                        );
                      })()}
                      <span className="rounded-full bg-[#FBF1EC] px-2.5 py-0.5 font-semibold text-[#C96442]">
                        Waiting for Owner Approval
                      </span>
                      <span className="font-semibold uppercase tracking-wider text-[#C96442]">{activePo.buyer_name}</span>
                      <span className="text-[#6B6860]">· {isNonCommercialDoc ? `Ref ${activePo.po_number}` : `PO ${activePo.po_number}`}</span>
                      {(() => {
                        const eng = describeExtractionEngine(activePo.extraction_engine);
                        if (!eng) return null;
                        return (
                          <span
                            title="Shows whether this PO was parsed by deterministic PDF code (no LLM) or Gemini AI"
                            className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                              eng.isAi
                                ? "bg-[#FFF3EC] text-[#C25427]"
                                : "bg-[#F4F3EF] text-[#5B5852]"
                            }`}
                          >
                            {eng.label}
                          </span>
                        );
                      })()}
                      {activePo.pdf_repair?.was_repaired && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[#EDF3EE] px-2 py-0.5 text-[11px] font-semibold text-[#3F6951]">
                          <Wrench className="h-3 w-3" /> Auto-repaired PDF
                        </span>
                      )}
                      {activePo.source_filename.toLowerCase().endsWith(".xlsx") && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[#F4F2EC] px-2 py-0.5 text-[11px] font-semibold text-[#57534E]">
                          <FileSpreadsheet className="h-3 w-3 text-[#C96442]" /> Excel PO
                        </span>
                      )}
                      {activePo.needs_ocr && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[#FBF1F0] px-2 py-0.5 text-[11px] font-semibold text-[#9E4742]">
                          <ScanLine className="h-3 w-3" /> Scanned PDF
                        </span>
                      )}
                    </div>
                    <h2 className="mt-1.5 font-serif text-2xl font-semibold text-[#141413]">{activePo.style_name}</h2>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {isOwner && (isNonCommercialDoc || activePo.total_pieces === 0) && (
                      <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-gradient-to-b from-[#EE7845] to-[#CE5224] px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:brightness-105">
                        <FileUp className="h-3.5 w-3.5" />
                        {linkingCommercial ? "Linking PO…" : "Link Commercial PO (PDF)"}
                        <input
                          type="file"
                          accept=".pdf"
                          disabled={linkingCommercial}
                          className="hidden"
                          onChange={(e) => {
                            handleLinkCommercialPo(activePo, e.target.files?.[0] || null);
                            e.target.value = "";
                          }}
                        />
                      </label>
                    )}
                    {activePo.has_stored_pdf && (
                      <a
                        href={api.poPdfUrl(activePo.id)}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-xl border border-[#E6E2D8] bg-white px-3 py-1.5 text-xs font-semibold text-[#161514] transition hover:border-[#DC5F30] hover:text-[#DC5F30]"
                      >
                        <ExternalLink className="h-3.5 w-3.5 text-[#DC5F30]" />
                        View Original PDF
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => setEditNumbersOpen(!editNumbersOpen)}
                      className="inline-flex items-center gap-1 rounded-xl border border-[#E6E2D8] bg-[#FAF9F5] px-3 py-1.5 text-xs font-medium text-[#57534E] hover:border-[#C96442]"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      {editNumbersOpen ? "Done editing" : "Edit figures"}
                    </button>
                    {isOwner && (
                      <button
                        type="button"
                        onClick={() => handleDiscard(activePo, true)}
                        title="Delete this pending PO permanently"
                        className="inline-flex items-center gap-1 rounded-xl border border-[#E6E2D8] bg-white px-3 py-1.5 text-xs font-semibold text-[#7A766E] transition hover:border-[#9E4742]/45 hover:bg-[#FBF1F0] hover:text-[#9E4742]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete PO
                      </button>
                    )}
                  </div>
                </div>

                {/* SECTION 1: COMMERCIAL SUMMARY & FLAGS */}
                <div className="space-y-4">
                  <div className="flex items-center gap-2">
                    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#141413] text-[11px] font-bold text-white">1</span>
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-[#141413]">
                      {isNonCommercialDoc
                        ? "Tech Pack Specs, Extracted Styles & Buyer Clauses"
                        : "Commercial Facts & Flagged Buyer Clauses"}
                    </h3>
                  </div>

                  {isNonCommercialDoc && (
                    <div className="rounded-xl border border-[#EAD4C8] bg-[#FFF8F4] px-4 py-3 text-xs leading-relaxed text-[#6E3E26]">
                      <strong className="text-[#B8471D]">
                        {activePo.document_type === "artwork_pack"
                          ? "Standalone Artwork Pack"
                          : activePo.is_rfq
                          ? "RfQ / Pre-Order Inquiry"
                          : `Standalone Tech Pack (${activePo.styles_count} ${activePo.styles_count === 1 ? "style" : "styles"} extracted)`}
                        :
                      </strong>{" "}
                      Quantities and order value are empty because no commercial PO is attached yet — this will NOT inflate your Order Book revenue. Click <strong>Approve</strong> to open all {activePo.styles_count} style{activePo.styles_count === 1 ? "" : "s"} in <strong>Styles</strong> for Fit Sample / Lab Dip / Strike-Off tracking, or attach this file inside an existing order via <strong>Attach Tech Pack</strong>.
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-3 rounded-xl bg-[#FAF9F5] p-4 sm:grid-cols-4">
                    <div>
                      <div className="text-[11px] text-[#6B6860]">Quantity</div>
                      <div className="mt-0.5 font-serif text-xl font-bold tabular-nums text-[#141413]">
                        {d.pieces > 0 ? `${d.pieces.toLocaleString()} pcs` : isNonCommercialDoc ? "PO Pending" : "0 pcs"}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#6B6860]">Order Value</div>
                      <div className="mt-0.5 font-serif text-xl font-bold tabular-nums text-[#C96442]">
                        {d.value > 0 ? (
                          <>
                            {formatMoney(d.value, d.currency)}{" "}
                            <span className="text-xs font-sans font-normal text-[#6B6860]">{d.currency}</span>
                          </>
                        ) : (
                          <span className="text-base font-sans font-semibold text-[#8C8880]">
                            {activePo.is_rfq ? "Quote Pending" : isNonCommercialDoc ? "PO Pending" : formatMoney(0, d.currency)}
                          </span>
                        )}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#6B6860]">Earliest Shipment</div>
                      <div className="mt-0.5 font-serif text-xl font-bold tabular-nums text-[#141413]">
                        {d.shipDate || "TBD"}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#6B6860]">
                        {isNonCommercialDoc || activePo.document_type === "tracker_sheet"
                          ? "Extracted Styles"
                          : "Styles & Ship Splits"}
                      </div>
                      <div className="mt-0.5 font-serif text-xl font-bold tabular-nums text-[#141413]">
                        {isNonCommercialDoc || activePo.document_type === "tracker_sheet" ? (
                          <>
                            {activePo.styles_count} style{activePo.styles_count === 1 ? "" : "s"}
                            {activePo.order_phase && (
                              <span className="ml-1.5 text-xs font-sans font-medium text-[#6B6860]">
                                · {activePo.order_phase.replace(/^Tech Pack\s*·?\s*/i, "")}
                              </span>
                            )}
                          </>
                        ) : (
                          <>
                            {activePo.styles_count} style{activePo.styles_count === 1 ? "" : "s"} · {activePo.sub_pos.length} split{activePo.sub_pos.length === 1 ? "" : "s"}
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Commercial Terms Strip (Payment Terms · Port of Loading · Forwarder · Avg FOB · PO Date) */}
                  {(activePo.payment_terms || activePo.port_of_loading || activePo.forwarder || activePo.order_date || (d.pieces > 0 && d.value > 0)) && (
                    <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-[#ECEAE4] bg-white/80 px-4 py-3 text-xs sm:grid-cols-5">
                      <div>
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8C8880]">Payment Terms</div>
                        <div className="mt-0.5 font-medium text-[#161514]">{activePo.payment_terms || "—"}</div>
                      </div>
                      <div>
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8C8880]">Port of Loading</div>
                        <div className="mt-0.5 font-medium text-[#161514]">{activePo.port_of_loading || "—"}</div>
                      </div>
                      <div>
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8C8880]">Forwarder</div>
                        <div className="mt-0.5 font-medium text-[#161514]">{activePo.forwarder || "—"}</div>
                      </div>
                      <div>
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8C8880]">Avg Unit FOB</div>
                        <div className="mt-0.5 font-semibold tabular-nums text-[#161514]">
                          {d.pieces > 0 && d.value > 0 ? formatMoney(d.value / d.pieces, d.currency) : "—"}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8C8880]">Order / Doc Date</div>
                        <div className="mt-0.5 font-medium tabular-nums text-[#161514]">{activePo.order_date || "—"}</div>
                      </div>
                    </div>
                  )}

                  {/* Visual Extracted Styles Preview Grid — Clickable to Inspect Full Specs Before Approval! */}
                  {stylesPreview.length > 0 && (
                    <div className="rounded-2xl border border-[#ECEAE4] bg-[#FAF9F6]/70 p-4">
                      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-[#161514]">
                          <Layers className="h-3.5 w-3.5 text-[#DC5F30]" />
                          <span>Extracted Styles in This Document ({stylesPreview.length})</span>
                          <span className="text-[11px] font-normal text-[#8C8880]">
                            — click any style card to inspect fabrics, trims, safety rules &amp; prints
                          </span>
                        </div>
                        {stylesPreview.length > 6 && (
                          <button
                            type="button"
                            onClick={() => setShowAllStylesPreview((v) => !v)}
                            className="text-xs font-semibold text-[#DC5F30] hover:underline"
                          >
                            {showAllStylesPreview ? "Show first 6" : `Show all ${stylesPreview.length} styles`}
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                        {visibleStylesPreview.map((st) => (
                          <button
                            key={st.id}
                            type="button"
                            onClick={() => {
                              setInspectStyleId(st.id);
                              setInspectStylePage(st.linked_pages?.[0] ?? 1);
                            }}
                            className="group flex items-start gap-3 rounded-xl border border-[#ECEAE4] bg-white p-3 text-left transition hover:-translate-y-0.5 hover:border-[#DC5F30]/60 hover:shadow-[0_6px_18px_rgba(220,95,48,0.10)]"
                          >
                            <div className="wt-garment-frame flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-lg p-1">
                              {st.thumbnail_url ? (
                                <img
                                  src={mediaUrl(st.thumbnail_url)}
                                  alt={st.style_name}
                                  className="h-full w-full object-contain"
                                />
                              ) : (
                                <span className="text-[10px] font-bold text-[#9A968E]">{st.style_code.slice(0, 6)}</span>
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-1.5">
                                <span className="truncate text-[10px] font-bold uppercase tracking-wider text-[#DC5F30]">
                                  {st.style_code}
                                </span>
                                <span
                                  className={`shrink-0 rounded-full px-2 py-0.5 text-[9px] font-semibold ${
                                    st.spec_status === "sketch_only"
                                      ? "bg-[#FBF6EC] text-[#8E642A]"
                                      : st.spec_status === "artwork_only"
                                      ? "bg-[#FFF3EC] text-[#C25427]"
                                      : "bg-[#EDF3EE] text-[#3F6951]"
                                  }`}
                                >
                                  {st.spec_status === "sketch_only"
                                    ? "Sketch Only"
                                    : st.spec_status === "artwork_only"
                                    ? "Artwork"
                                    : "Full Spec"}
                                </span>
                              </div>
                              <div className="mt-0.5 truncate text-xs font-semibold text-[#161514] group-hover:text-[#DC5F30]" title={st.style_name}>
                                {st.style_name}
                              </div>
                              <div className="mt-1 line-clamp-1 text-[11px] text-[#64615B]">
                                {st.fabric_description || "Fabric pending"}
                              </div>
                              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-[10px] text-[#8C8880]">
                                <div className="flex flex-wrap gap-1.5">
                                  {st.sample_size && <span className="rounded bg-[#F6F5F2] px-1.5 py-0.5 font-medium text-[#5B5852]">Size {st.sample_size}</span>}
                                  {st.components_count > 0 && <span>{st.components_count} fabrics</span>}
                                  {st.trims_count > 0 && <span>· {st.trims_count} trims</span>}
                                  {st.compliance_count > 0 && <span>· {st.compliance_count} rules</span>}
                                  {st.total_pieces > 0 && <span>· {st.total_pieces.toLocaleString()} pcs</span>}
                                </div>
                                <span className="inline-flex items-center gap-0.5 font-semibold text-[#DC5F30] opacity-80 group-hover:opacity-100">
                                  <Eye className="h-3 w-3" /> Details
                                </span>
                              </div>
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {(editNumbersOpen || activePo.needs_ocr) && (
                    <div className="grid grid-cols-2 gap-3 rounded-xl border border-[#EAD4C8] bg-[#FBF1EC]/50 p-4 text-xs sm:grid-cols-4">
                      <div>
                        <label className="font-semibold text-[#57534E]">Total Pieces</label>
                        <input
                          type="number"
                          value={d.pieces}
                          onChange={(e) => patchDraft(activePo, { pieces: parseInt(e.target.value, 10) || 0 })}
                          className="mt-1 w-full rounded-lg border border-[#E6E2D8] bg-white px-2.5 py-1.5 font-semibold tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="font-semibold text-[#57534E]">Order Value</label>
                        <input
                          type="number"
                          step="0.01"
                          value={d.value}
                          onChange={(e) => patchDraft(activePo, { value: parseFloat(e.target.value) || 0 })}
                          className="mt-1 w-full rounded-lg border border-[#E6E2D8] bg-white px-2.5 py-1.5 font-semibold tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="font-semibold text-[#57534E]">Currency</label>
                        <select
                          value={d.currency}
                          onChange={(e) => patchDraft(activePo, { currency: e.target.value })}
                          className="mt-1 w-full rounded-lg border border-[#E6E2D8] bg-white px-2.5 py-1.5 font-semibold"
                        >
                          <option value="USD">USD ($)</option>
                          <option value="EUR">EUR (€)</option>
                          <option value="GBP">GBP (£)</option>
                          <option value="INR">INR (₹)</option>
                        </select>
                      </div>
                      <div>
                        <label className="font-semibold text-[#57534E]">Earliest Ship Date</label>
                        <input
                          type="date"
                          value={d.shipDate}
                          onChange={(e) => patchDraft(activePo, { shipDate: e.target.value })}
                          className="mt-1 w-full rounded-lg border border-[#E6E2D8] bg-white px-2.5 py-1.5 font-semibold"
                        />
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    <div className="rounded-xl border border-[#E6E2D8] bg-[#FAF9F5]/60 p-4 text-xs">
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-[#141413]">
                          {isNonCommercialDoc ? "Document & Vision Extraction Checks" : "Math Cross-Checks"}
                        </span>
                        {activePo.has_stored_pdf &&
                          (activePo.vision_enrichment_status === "ready_needs_api_key" ||
                            (activePo.visual_pages_detected?.length ?? 0) > 0 ||
                            activePo.document_type === "tech_pack" ||
                            activePo.document_type === "artwork_pack") && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              {activePo.vision_enrichment_status === "completed" && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-[#EDF3EE] px-2 py-0.5 text-[10px] font-semibold text-[#2F5941]">
                                  <CheckCircle2 className="h-3 w-3" />
                                  Scanned{activePo.vision_model_used ? ` · ${activePo.vision_model_used}` : ""}
                                </span>
                              )}
                              {confirmRescanPoId === activePo.id ? (
                                <div className="inline-flex items-center gap-1.5 rounded-lg border border-[#EAC5B2] bg-[#FFF4EE] px-2 py-1 text-[10px] font-semibold text-[#A84820]">
                                  <span>Uses 1 Gemini Vision call (High Quality):</span>
                                  <button
                                    type="button"
                                    disabled={visionScanningPoId === activePo.id}
                                    onClick={() => handleRunVisionOcr(activePo)}
                                    className="rounded bg-[#DC5F30] px-2 py-0.5 text-white hover:bg-[#B8471D]"
                                  >
                                    Confirm Re-Scan
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmRescanPoId(null)}
                                    className="text-[#64615B] hover:text-[#161514]"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  disabled={visionScanningPoId === activePo.id}
                                  title="Reads image-locked artwork pages at highest quality to extract print dimensions, placements & stitch notes"
                                  onClick={() => {
                                    if (activePo.vision_enrichment_status === "completed") {
                                      setConfirmRescanPoId(activePo.id);
                                    } else {
                                      handleRunVisionOcr(activePo);
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg border border-[#DC5F30]/35 bg-[#FFF3EC] px-2.5 py-1 text-[11px] font-semibold text-[#C25427] transition hover:bg-[#DC5F30] hover:text-white disabled:opacity-50"
                                >
                                  <Sparkles className="h-3 w-3" />
                                  {visionScanningPoId === activePo.id
                                    ? "Scanning visual pages (High Quality)..."
                                    : activePo.vision_enrichment_status === "completed"
                                    ? "Re-Scan Visual Pages"
                                    : "Scan Visual Pages (Gemini Vision)"}
                                </button>
                              )}
                            </div>
                          )}
                      </div>
                      <p className="mb-2.5 text-[11px] text-[#8C8880]">
                        {activePo.vision_enrichment_status === "completed"
                          ? "Visual artwork & print spec pages were already read at highest quality — only re-scan if you changed Gemini models in Settings."
                          : "Plain PDF text is extracted free (0 AI tokens). Gemini Vision reads image-locked print sizes, placements & stitch callouts."}
                      </p>
                      <div className="space-y-1.5 text-[#57534E]">
                        {activePo.math_checks.map((c, i) => (
                          <div key={i} className="flex items-start gap-2">
                            <Check className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${c.passed ? "text-[#3F6951]" : "text-[#9E4742]"}`} />
                            <span><strong>{c.name}:</strong> {c.detail}</span>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="rounded-xl border border-[#9E4742]/20 bg-[#FBF1F0]/50 p-4 text-xs">
                      <div className="mb-2 flex items-center gap-1.5 font-semibold text-[#9E4742]">
                        <AlertCircle className="h-3.5 w-3.5" />{" "}
                        {isNonCommercialDoc ? "Tech Pack & Spec Alerts" : "Buyer Penalty & Compliance Flags"} ({activePo.penalty_warnings.length})
                      </div>
                      <div className="space-y-2.5">
                        {activePo.penalty_warnings.length === 0 ? (
                          <div className="text-[#6B6860]">No high-risk clauses or spec warnings detected.</div>
                        ) : (
                          activePo.penalty_warnings.map((w, i) => {
                            const tag = classifyAlertTag(w);
                            return (
                              <div key={i} className="rounded-lg border border-white/80 bg-white/75 p-2.5">
                                <div className="flex flex-wrap items-center justify-between gap-1.5">
                                  <span className="font-semibold text-[#141413]">{w.title}</span>
                                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${tag.cls}`}>
                                    {tag.label}
                                  </span>
                                </div>
                                <div className="mt-1 text-[#57534E]">{w.clause}</div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Clickable Gemini Vision Extracted Print Measurements & Placement Preview (Opens Side-by-Side PDF Page Proof!) */}
                  {(activePo.vision_specs_preview || []).length > 0 && (
                    <div className="rounded-2xl border border-[#DFD7CA] bg-[#FAF8F4] p-4 text-xs">
                      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-[#161514]">
                          <Sparkles className="h-3.5 w-3.5 text-[#DC5F30]" />
                          Gemini Vision OCR — Print Measurements &amp; Placements ({activePo.vision_specs_preview?.length})
                        </span>
                        <span className="rounded-full bg-[#EDF3EE] px-2.5 py-0.5 text-[10px] font-semibold text-[#3F6951]">
                          Click any card to compare side-by-side with the PDF page
                        </span>
                      </div>
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                        {(activePo.vision_specs_preview || []).map((vp, idx) => (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => setInspectVisionIdx(idx)}
                            className="group rounded-xl border border-[#ECEAE4] bg-white p-3 text-left transition hover:-translate-y-0.5 hover:border-[#DC5F30]/60 hover:shadow-[0_6px_18px_rgba(220,95,48,0.10)]"
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="truncate font-semibold text-[#161514] group-hover:text-[#DC5F30]">
                                {vp.placement || vp.combo || `Visual Print ${idx + 1}`}
                              </span>
                              {vp.page_number && (
                                <span className="shrink-0 rounded bg-[#FFF3EC] px-1.5 py-0.5 text-[10px] font-semibold text-[#C25427]">
                                  p.{vp.page_number}
                                </span>
                              )}
                            </div>
                            {vp.style_code && (
                              <div className="mt-0.5 truncate text-[10px] font-medium text-[#8C8880]">
                                Style {vp.style_code}{vp.style_name ? ` · ${vp.style_name}` : ""}
                              </div>
                            )}
                            {vp.print_type && <div className="mt-0.5 font-medium text-[#DC5F30]">{vp.print_type}</div>}
                            <div className="mt-1.5 flex flex-wrap gap-1.5">
                              {vp.dimensions && (
                                <span className="inline-flex items-center gap-1 rounded-md bg-[#FFF3EC] px-2 py-0.5 text-[10px] font-semibold text-[#C25427]">
                                  <Ruler className="h-2.5 w-2.5" /> {vp.dimensions}
                                </span>
                              )}
                              {vp.placement_measurements && (
                                <span className="rounded-md bg-[#EDF3EE] px-2 py-0.5 text-[10px] font-semibold text-[#2F5941]">
                                  Placement: {vp.placement_measurements}
                                </span>
                              )}
                            </div>
                            {(vp.print_colors || []).length > 0 && (
                              <div className="mt-1.5 flex flex-wrap gap-1">
                                {(vp.print_colors || []).slice(0, 4).map((pc, i) => (
                                  <span key={i} className="rounded-full bg-[#F6F5F2] px-2 py-0.5 text-[10px] text-[#5B5852]">
                                    {pc.color_name}
                                  </span>
                                ))}
                              </div>
                            )}
                            <div className="mt-2 flex items-center justify-between text-[10px] font-semibold text-[#DC5F30]">
                              <span className="truncate text-[#64615B] font-normal">{vp.notes || "Verify against artwork sheet"}</span>
                              <span className="ml-2 inline-flex shrink-0 items-center gap-0.5">
                                <Eye className="h-3 w-3" /> Inspect
                              </span>
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* SECTION 2: TEAM ASSIGNMENT (Single OR Multi-Merchandiser Style Split!) */}
                <div className="space-y-4 border-t border-[#EFECE4] pt-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#141413] text-[11px] font-bold text-white">2</span>
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-[#141413]">
                        Assign Team &amp; Confirm Fabric
                      </h3>
                    </div>

                    {stylesPreview.length > 1 && (
                      <div className="inline-flex rounded-xl border border-[#E6E2D8] bg-[#FAF9F5] p-0.5 text-[11px] font-semibold">
                        <button
                          type="button"
                          onClick={() => patchDraft(activePo, { splitMode: false })}
                          className={`rounded-lg px-3 py-1 transition ${
                            !d.splitMode ? "bg-[#161514] text-white" : "text-[#64615B] hover:text-[#161514]"
                          }`}
                        >
                          One Merchandiser (All {stylesPreview.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const stIds = stylesPreview.map((s) => s.id);
                            const ids = d.splitMerchIds.length >= 2
                              ? d.splitMerchIds
                              : merchandisers.slice(0, Math.min(3, merchandisers.length)).map((m) => m.id);
                            const counts = buildBalancedCounts(stIds.length, ids);
                            const mapped = buildStyleMerchMapFromCounts(
                              stIds,
                              ids,
                              counts,
                              Number(d.merchId || merchandisers[0]?.id || 0)
                            );
                            patchDraft(activePo, {
                              splitMode: true,
                              splitMerchIds: ids,
                              splitCounts: counts,
                              styleMerchMap: mapped,
                            });
                          }}
                          className={`inline-flex items-center gap-1 rounded-lg px-3 py-1 transition ${
                            d.splitMode ? "bg-[#DC5F30] text-white" : "text-[#64615B] hover:text-[#DC5F30]"
                          }`}
                        >
                          <Split className="h-3 w-3" />
                          Split Across Merchandisers
                        </button>
                      </div>
                    )}
                  </div>

                  {!d.splitMode ? (
                    <div className="space-y-3">
                      <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
                        <div>
                          <label className="font-semibold text-[#57534E]">Team Manager</label>
                          <select
                            value={d.managerId}
                            onChange={(e) => patchDraft(activePo, { managerId: e.target.value ? Number(e.target.value) : "" })}
                            className="mt-1 w-full rounded-xl border border-[#E6E2D8] bg-[#FAF9F5] px-3 py-2.5 font-semibold text-[#141413]"
                          >
                            {managers.map((m) => (
                              <option key={m.id} value={m.id}>{m.name} ({m.active_styles_count} team styles)</option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <div className="flex items-center justify-between gap-2">
                            <label className="font-semibold text-[#57534E]">Merchandiser</label>
                            {isOwner && (
                              <button
                                type="button"
                                onClick={() => openAddStaffDrawer(d.managerId)}
                                className="inline-flex items-center gap-1 rounded-lg bg-[#FFF3EC] px-2 py-0.5 text-[10px] font-semibold text-[#C25427] transition hover:bg-[#DC5F30] hover:text-white"
                              >
                                <UserPlus className="h-3 w-3" /> + Add Merchandiser
                              </button>
                            )}
                          </div>
                          <select
                            value={d.merchId}
                            onChange={(e) => patchDraft(activePo, { merchId: e.target.value ? Number(e.target.value) : "" })}
                            className="mt-1 w-full rounded-xl border border-[#E6E2D8] bg-[#FAF9F5] px-3 py-2.5 font-semibold text-[#141413]"
                          >
                            {merchandisers.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.name} ({m.active_styles_count} active styles · {m.on_time_rate_pct}%)
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="font-semibold text-[#57534E]">
                            {stylesPreview.length > 1 ? "Fabrics (Per-Style Preserved)" : "Fabric Confirmation"}
                          </label>
                          {stylesPreview.length > 1 ? (
                            <div className="mt-1 rounded-xl border border-[#DCEAE1] bg-[#EDF3EE]/60 px-3 py-2.5 text-[11px] font-medium text-[#2E5E42]">
                              All {stylesPreview.length} styles keep their own extracted fabric &amp; GSM (click any style card above to verify).
                            </div>
                          ) : (
                            <input
                              value={d.fabric}
                              onChange={(e) => patchDraft(activePo, { fabric: e.target.value })}
                              className="mt-1 w-full rounded-xl border border-[#E6E2D8] bg-[#FAF9F5] px-3 py-2.5 text-[#141413]"
                            />
                          )}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-4 rounded-2xl border border-[#EAD4C8] bg-[#FFF8F4]/70 p-4 text-xs">
                      {/* Step 1: Explicit Manager Team Filter + Multi-Merchandiser Picker */}
                      <div className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 font-semibold text-[#161514]">
                            <Users className="h-3.5 w-3.5 text-[#DC5F30]" />
                            1. Filter by Team Manager &amp; Pick Merchandisers ({stylesPreview.length} styles)
                          </span>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[11px] text-[#8C8880]">
                              Pick one Manager&apos;s team or mix across Managers
                            </span>
                            {isOwner && (
                              <button
                                type="button"
                                onClick={() =>
                                  openAddStaffDrawer(
                                    typeof splitManagerFilter === "number" ? splitManagerFilter : d.managerId
                                  )
                                }
                                className="inline-flex items-center gap-1 rounded-lg border border-[#DC5F30]/40 bg-white px-2.5 py-1 text-[11px] font-semibold text-[#C25427] shadow-2xs transition hover:bg-[#DC5F30] hover:text-white"
                              >
                                <UserPlus className="h-3.5 w-3.5" />
                                Add Merchandiser
                                {typeof splitManagerFilter === "number"
                                  ? ` to ${managers.find((m) => m.id === splitManagerFilter)?.name.split(" ")[0] || "Team"}'s Team`
                                  : ""}
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Explicit Manager Selector Pills */}
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="mr-1 text-[11px] font-semibold text-[#5B5852]">Team Manager:</span>
                          <button
                            type="button"
                            onClick={() => setSplitManagerFilter("all")}
                            className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                              splitManagerFilter === "all"
                                ? "bg-[#161514] text-white"
                                : "border border-[#E6E2D8] bg-white text-[#5B5852] hover:border-[#DC5F30]"
                            }`}
                          >
                            All Managers ({merchandisers.length})
                          </button>
                          {managers.map((mgr) => {
                            const teamCount = merchandisers.filter((m) => m.manager_id === mgr.id).length;
                            const active = splitManagerFilter === mgr.id;
                            return (
                              <button
                                key={mgr.id}
                                type="button"
                                onClick={() => {
                                  setSplitManagerFilter(mgr.id);
                                  const teamIds = merchandisers.filter((m) => m.manager_id === mgr.id).map((m) => m.id);
                                  if (teamIds.length > 0) {
                                    const stIds = stylesPreview.map((s) => s.id);
                                    const nextCounts = buildBalancedCounts(stIds.length, teamIds);
                                    const nextMap = buildStyleMerchMapFromCounts(stIds, teamIds, nextCounts, teamIds[0]);
                                    const nextMgrMap = { ...(d.splitManagerMap || {}) };
                                    for (const tid of teamIds) nextMgrMap[tid] = mgr.id;
                                    patchDraft(activePo, {
                                      managerId: mgr.id,
                                      splitMerchIds: teamIds,
                                      splitCounts: nextCounts,
                                      splitManagerMap: nextMgrMap,
                                      styleMerchMap: nextMap,
                                    });
                                  }
                                }}
                                className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                                  active
                                    ? "bg-[#DC5F30] text-white shadow-xs"
                                    : "border border-[#E6E2D8] bg-white text-[#5B5852] hover:border-[#DC5F30] hover:text-[#DC5F30]"
                                }`}
                              >
                                {mgr.name} ({teamCount})
                              </button>
                            );
                          })}
                        </div>

                        <div className="flex flex-wrap gap-1.5">
                          {merchandisers
                            .filter((m) => splitManagerFilter === "all" || m.manager_id === splitManagerFilter)
                            .map((m) => {
                              const selected = d.splitMerchIds.includes(m.id);
                              const mgrObj = managers.find((x) => x.id === (d.splitManagerMap?.[m.id] || m.manager_id));
                              return (
                                <button
                                  key={m.id}
                                  type="button"
                                  onClick={() => {
                                    const nextIds = selected
                                      ? d.splitMerchIds.filter((id) => id !== m.id)
                                      : [...d.splitMerchIds, m.id];
                                    if (nextIds.length === 0) return;
                                    const stIds = stylesPreview.map((s) => s.id);
                                    const nextCounts = buildBalancedCounts(stIds.length, nextIds);
                                    const nextMap = buildStyleMerchMapFromCounts(stIds, nextIds, nextCounts, nextIds[0]);
                                    patchDraft(activePo, {
                                      splitMerchIds: nextIds,
                                      splitCounts: nextCounts,
                                      styleMerchMap: nextMap,
                                    });
                                  }}
                                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 font-semibold transition ${
                                    selected
                                      ? "border-[#DC5F30] bg-[#DC5F30] text-white shadow-xs"
                                      : "border-[#E6E2D8] bg-white text-[#5B5852] hover:border-[#DC5F30]/50"
                                  }`}
                                >
                                  {selected && <Check className="h-3 w-3" />}
                                  <span>{m.name}</span>
                                  <span className={`text-[10px] ${selected ? "text-white/85" : "text-[#8C8880]"}`}>
                                    ({mgrObj ? `Mgr: ${mgrObj.name.split(" ")[0]} · ` : ""}{m.active_styles_count} active)
                                  </span>
                                </button>
                              );
                            })}
                        </div>
                      </div>

                      {/* Adjustable Quota Inputs (e.g. 6, 6, 7) + Explicit Manager Assignment per Merchandiser */}
                      {(() => {
                        const stIds = stylesPreview.map((s) => s.id);
                        const quotaSum = d.splitMerchIds.reduce((acc, id) => acc + (Number(d.splitCounts[id]) || 0), 0);
                        const liveCounts: Record<number, number> = {};
                        for (const st of stylesPreview) {
                          const assigned = d.styleMerchMap[st.id];
                          if (assigned) liveCounts[assigned] = (liveCounts[assigned] || 0) + 1;
                        }
                        return (
                          <>
                            <div className="rounded-xl border border-[#F0DDD2] bg-white p-3.5">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-semibold text-[#161514]">
                                  2. Set Style Counts &amp; Supervising Manager ({quotaSum} / {stylesPreview.length} styles)
                                </span>
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const balanced = buildBalancedCounts(stIds.length, d.splitMerchIds);
                                      const mapped = buildStyleMerchMapFromCounts(stIds, d.splitMerchIds, balanced, d.splitMerchIds[0]);
                                      patchDraft(activePo, { splitCounts: balanced, styleMerchMap: mapped });
                                    }}
                                    className="rounded-lg border border-[#E6E2D8] bg-[#FAF9F5] px-2.5 py-1 text-[11px] font-semibold text-[#5B5852] hover:border-[#DC5F30] hover:text-[#DC5F30]"
                                  >
                                    Auto-Split Evenly ({Object.values(buildBalancedCounts(stIds.length, d.splitMerchIds)).join(" · ")})
                                  </button>
                                </div>
                              </div>

                              <div className="mt-2.5 grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
                                {d.splitMerchIds.map((mid) => {
                                  const m = merchandisers.find((u) => u.id === mid);
                                  if (!m) return null;
                                  const assignedMgr = d.splitManagerMap?.[mid] ?? m.manager_id ?? managers[0]?.id ?? "";
                                  return (
                                    <div
                                      key={mid}
                                      className="flex flex-col gap-2 rounded-xl border border-[#ECEAE4] bg-[#FAF9F6] p-3"
                                    >
                                      <div className="flex items-center justify-between gap-2">
                                        <div>
                                          <div className="font-semibold text-[#161514]">{m.name}</div>
                                          <div className="text-[10px] text-[#8C8880]">
                                            Assigned: {liveCounts[mid] || 0} style{(liveCounts[mid] || 0) === 1 ? "" : "s"}
                                          </div>
                                        </div>
                                        <input
                                          type="number"
                                          min={0}
                                          max={stylesPreview.length}
                                          value={d.splitCounts[mid] ?? 0}
                                          onChange={(e) => {
                                            const val = Math.max(0, parseInt(e.target.value, 10) || 0);
                                            const nextCounts = { ...d.splitCounts, [mid]: val };
                                            const nextMap = buildStyleMerchMapFromCounts(stIds, d.splitMerchIds, nextCounts, d.splitMerchIds[0]);
                                            patchDraft(activePo, { splitCounts: nextCounts, styleMerchMap: nextMap });
                                          }}
                                          className="w-14 rounded-lg border border-[#DAD5CA] bg-white px-2 py-1 text-center font-bold tabular-nums text-[#161514] outline-none focus:border-[#DC5F30]"
                                        />
                                      </div>
                                      <div className="flex items-center justify-between gap-2 border-t border-[#ECEAE4] pt-2">
                                        <span className="text-[10px] font-semibold text-[#64615B]">Manager:</span>
                                        <select
                                          value={assignedMgr}
                                          onChange={(e) => {
                                            const nextMgrId = Number(e.target.value);
                                            patchDraft(activePo, {
                                              splitManagerMap: { ...(d.splitManagerMap || {}), [mid]: nextMgrId },
                                            });
                                          }}
                                          className="flex-1 rounded-lg border border-[#E6E2D8] bg-white px-2 py-1 text-[11px] font-semibold text-[#161514] outline-none focus:border-[#DC5F30]"
                                        >
                                          {managers.map((mgr) => (
                                            <option key={mgr.id} value={mgr.id}>
                                              {mgr.name}
                                            </option>
                                          ))}
                                        </select>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                              {quotaSum !== stylesPreview.length && (
                                <p className="mt-2 text-[11px] font-medium text-[#C84E21]">
                                  Note: Counts sum to {quotaSum} instead of {stylesPreview.length} — any unassigned styles default to the last selected merchandiser, or click Auto-Split Evenly.
                                </p>
                              )}
                            </div>

                            {/* Individual Style Override List */}
                            <div className="rounded-xl border border-[#ECEAE4] bg-white p-3.5">
                              <div className="mb-2 flex items-center justify-between">
                                <span className="font-semibold text-[#161514]">
                                  3. Fine-Tune Individual Styles ({stylesPreview.length})
                                </span>
                                <span className="text-[11px] text-[#8C8880]">Override any single style below</span>
                              </div>
                              <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
                                {stylesPreview.map((st, idx) => (
                                  <div
                                    key={st.id}
                                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#F2F0EB] bg-[#FAF9F6]/70 px-3 py-2"
                                  >
                                    <div className="flex min-w-0 items-center gap-2.5">
                                      <span className="w-5 text-[10px] font-bold tabular-nums text-[#9A968E]">{idx + 1}.</span>
                                      <div className="wt-garment-frame flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded p-0.5">
                                        {st.thumbnail_url ? (
                                          <img src={mediaUrl(st.thumbnail_url)} alt={st.style_code} className="h-full w-full object-contain" />
                                        ) : (
                                          <span className="text-[8px] font-bold text-[#9A968E]">{st.style_code.slice(0, 4)}</span>
                                        )}
                                      </div>
                                      <div className="min-w-0">
                                        <div className="flex items-center gap-1.5">
                                          <span className="font-semibold text-[#161514]">{st.style_code}</span>
                                          <span className="truncate text-[#5B5852]">{st.style_name}</span>
                                        </div>
                                      </div>
                                    </div>
                                    <select
                                      value={d.styleMerchMap[st.id] || ""}
                                      onChange={(e) => {
                                        const chosen = Number(e.target.value);
                                        const nextMap = { ...d.styleMerchMap, [st.id]: chosen };
                                        const nextCounts: Record<number, number> = {};
                                        const nextIds = d.splitMerchIds.includes(chosen)
                                          ? d.splitMerchIds
                                          : [...d.splitMerchIds, chosen];
                                        for (const sid of stIds) {
                                          const mm = nextMap[sid];
                                          if (mm) nextCounts[mm] = (nextCounts[mm] || 0) + 1;
                                        }
                                        patchDraft(activePo, {
                                          splitMerchIds: nextIds,
                                          splitCounts: nextCounts,
                                          styleMerchMap: nextMap,
                                        });
                                      }}
                                      className="rounded-lg border border-[#E6E2D8] bg-white px-2.5 py-1 text-xs font-semibold text-[#161514] outline-none focus:border-[#DC5F30]"
                                    >
                                      {merchandisers.map((m) => (
                                        <option key={m.id} value={m.id}>{m.name}</option>
                                      ))}
                                    </select>
                                  </div>
                                ))}
                              </div>
                            </div>

                            <div className="rounded-xl border border-[#DCEAE1] bg-[#EDF3EE]/60 px-3.5 py-2.5 text-[11px] font-medium text-[#2E5E42]">
                              <strong>Per-Style Fabrics Preserved:</strong> All {stylesPreview.length} styles keep their own individual fabric &amp; GSM extracted from the document (nothing is overwritten on approval).
                            </div>
                          </>
                        );
                      })()}
                    </div>
                  )}

                  {/* Inline Quick-Add Merchandiser Drawer (works in both One-Merchandiser and Split modes!) */}
                  {addStaffOpen && isOwner && (
                    <div className="rounded-2xl border border-[#EAC5B2] bg-[#FFF8F4] p-4 text-xs shadow-xs">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 font-semibold text-[#161514]">
                          <UserPlus className="h-4 w-4 text-[#DC5F30]" />
                          Add New Merchandiser to Team
                        </div>
                        <button
                          type="button"
                          onClick={() => setAddStaffOpen(false)}
                          className="rounded-lg p-1 text-[#8C8880] hover:bg-white hover:text-[#161514]"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                      <p className="mt-0.5 text-[11px] text-[#64615B]">
                        Creates the staff account immediately under the selected Team Manager (default password: <strong>wintrack2026</strong>) and selects them for this PO.
                      </p>
                      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-4">
                        <div>
                          <label className="text-[11px] font-semibold text-[#5B5852]">Full Name *</label>
                          <input
                            value={newStaffName}
                            onChange={(e) => setNewStaffName(e.target.value)}
                            placeholder="e.g. Nirmala Devi"
                            className="mt-1 w-full rounded-xl border border-[#E6E2D8] bg-white px-3 py-2 text-xs text-[#161514] outline-none focus:border-[#DC5F30]"
                          />
                        </div>
                        <div>
                          <label className="text-[11px] font-semibold text-[#5B5852]">Team Manager</label>
                          <select
                            value={newStaffManagerId}
                            onChange={(e) => setNewStaffManagerId(e.target.value ? Number(e.target.value) : "")}
                            className="mt-1 w-full rounded-xl border border-[#E6E2D8] bg-white px-3 py-2 text-xs font-semibold text-[#161514] outline-none focus:border-[#DC5F30]"
                          >
                            {managers.map((mgr) => (
                              <option key={mgr.id} value={mgr.id}>
                                {mgr.name}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="text-[11px] font-semibold text-[#5B5852]">Email (optional)</label>
                          <input
                            value={newStaffEmail}
                            onChange={(e) => setNewStaffEmail(e.target.value)}
                            placeholder="auto-generated if blank"
                            className="mt-1 w-full rounded-xl border border-[#E6E2D8] bg-white px-3 py-2 text-xs text-[#161514] outline-none focus:border-[#DC5F30]"
                          />
                        </div>
                        <div>
                          <label className="text-[11px] font-semibold text-[#5B5852]">WhatsApp / Phone</label>
                          <input
                            value={newStaffPhone}
                            onChange={(e) => setNewStaffPhone(e.target.value)}
                            placeholder="+91 98422 ..."
                            className="mt-1 w-full rounded-xl border border-[#E6E2D8] bg-white px-3 py-2 text-xs text-[#161514] outline-none focus:border-[#DC5F30]"
                          />
                        </div>
                      </div>
                      {addStaffErr && (
                        <div className="mt-2.5 rounded-lg bg-[#FBF1F0] px-3 py-1.5 text-[11px] font-semibold text-[#9E4742]">
                          {addStaffErr}
                        </div>
                      )}
                      <div className="mt-3 flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setAddStaffOpen(false)}
                          className="rounded-xl border border-[#E6E2D8] bg-white px-3.5 py-1.5 text-xs font-semibold text-[#5B5852] hover:text-[#161514]"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={addingStaff}
                          onClick={() => handleCreateInlineMerchandiser(activePo)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[#DC5F30] px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-[#C25427] disabled:opacity-50"
                        >
                          <UserPlus className="h-3.5 w-3.5" />
                          {addingStaff ? "Adding..." : "Save & Add to Split"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* SECTION 3: CLEAN CHRONOLOGICAL MERCHANDISING SCHEDULE (STEP 1 -> TEST SAMPLE SENT) */}
                <div className="space-y-4 border-t border-[#EFECE4] pt-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#141413] text-[11px] font-bold text-white">3</span>
                      <div>
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-[#141413]">
                          Merchandising Schedule (Step 1 → Test Sample Sent)
                        </h3>
                        <p className="text-xs text-[#6B6860]">
                          Clean merchandising flow from Day 1 Sampling &amp; Bulk Fabric Readiness up to Test Sample dispatch — no production clutter.
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Sheet Dates Control: Keep Per-Style Extracted Dates OR Clear & Start Blank */}
                  {(() => {
                    const totalSt = stylesPreview.length;
                    const stageCounts: Record<string, { label: string; count: number }> = {};
                    let factorySchedCount = 0;
                    for (const st of stylesPreview) {
                      if (st.factory_schedule && Object.keys(st.factory_schedule).length > 0) {
                        factorySchedCount += 1;
                      }
                      for (const sd of st.stage_dates_preview || []) {
                        const hasVal = Boolean(sd.target_date || sd.sent_at || sd.completed_at || (sd.round_log && sd.round_log.length > 0));
                        if (hasVal) {
                          if (!stageCounts[sd.stage_key]) {
                            stageCounts[sd.stage_key] = { label: sd.stage_label, count: 0 };
                          }
                          stageCounts[sd.stage_key].count += 1;
                        }
                      }
                    }
                    const populatedStages = Object.entries(stageCounts);

                    return (
                      <>
                        <div className="rounded-2xl border border-[#E6E2D8] bg-[#FAF9F6] p-4 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div>
                              <div className="flex items-center gap-1.5 font-semibold text-[#161514]">
                                <Calendar className="h-3.5 w-3.5 text-[#DC5F30]" />
                                Sheet / PO Dates Handling
                              </div>
                              <p className="mt-0.5 text-[11px] text-[#64615B]">
                                {d.clearImportedDates
                                  ? "Imported dates will be wiped on approval so your merchandisers enter fresh planned dates per style."
                                  : totalSt > 1
                                  ? `Each of the ${totalSt} styles preserves its own individual dates extracted from the sheet (never overwritten by Row 1).`
                                  : "Uses dates extracted from the PO/sheet below — edit any date or switch to start blank."}
                              </p>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              {!d.clearImportedDates && (
                                <button
                                  type="button"
                                  disabled={suggestingPoDates}
                                  onClick={() => handleSuggestPoDates(activePo)}
                                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#EAD4C8] bg-[#FFF4EE] px-3 py-1.5 text-[11px] font-semibold text-[#C25427] transition hover:bg-[#FFE6D7] disabled:opacity-50"
                                >
                                  <Sparkles className="h-3.5 w-3.5" />
                                  {suggestingPoDates ? "Calculating…" : "Auto-Fill Recommended Dates"}
                                </button>
                              )}
                              <div className="inline-flex rounded-xl border border-[#E6E2D8] bg-white p-1 text-[11px] font-semibold">
                                <button
                                  type="button"
                                  onClick={() => patchDraft(activePo, { clearImportedDates: false })}
                                  className={`rounded-lg px-3 py-1.5 transition ${
                                    !d.clearImportedDates
                                      ? "bg-[#3F6951] text-white"
                                      : "text-[#64615B] hover:text-[#161514]"
                                  }`}
                                >
                                  Keep / Fill dates
                                </button>
                                <button
                                  type="button"
                                  onClick={() => patchDraft(activePo, { clearImportedDates: true })}
                                  className={`rounded-lg px-3 py-1.5 transition ${
                                    d.clearImportedDates
                                      ? "bg-[#C25427] text-white"
                                      : "text-[#64615B] hover:text-[#161514]"
                                  }`}
                                >
                                  Do NOT import dates (24h Staff Plan)
                                </button>
                              </div>
                            </div>
                          </div>

                          {!d.clearImportedDates && totalSt > 1 && (populatedStages.length > 0 || factorySchedCount > 0) && (
                            <div className="mt-3 border-t border-[#ECEAE4] pt-3">
                              <div className="mb-1.5 text-[11px] font-semibold text-[#5B5852]">
                                Extracted Per-Style Dates Found in This Sheet (click any style card in Section 1 to view its full schedule):
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {populatedStages.map(([k, info]) => (
                                  <span
                                    key={k}
                                    className="inline-flex items-center gap-1 rounded-full border border-[#B8D7C4] bg-[#EDF3EE] px-2.5 py-0.5 text-[11px] font-semibold text-[#2E5E42] tabular-nums"
                                  >
                                    {info.label}: {info.count}/{totalSt}
                                  </span>
                                ))}
                                {factorySchedCount > 0 && (
                                  <span className="inline-flex items-center gap-1 rounded-full border border-[#DFD7CA] bg-white px-2.5 py-0.5 text-[11px] font-semibold text-[#5B5852] tabular-nums">
                                    Optional Factory Schedule (PCD → Inspection): {factorySchedCount}/{totalSt}
                                  </span>
                                )}
                              </div>
                            </div>
                          )}
                        </div>

                        <div className="space-y-4">
                          {PHASE_SPEC.map((phase) => {
                            const baseKeySet = new Set(phase.keys);
                            const trackKeySet = new Set(phase.trackKeys);
                            const matched = uniqueCps
                              .filter(
                                (c) =>
                                  c.stage_key !== "po_received" &&
                                  isStageEnabled(c) &&
                                  (baseKeySet.has(c.stage_key) ||
                                    (c.stage_key.startsWith("custom_") && trackKeySet.has(c.track || "initial_sampling")))
                              )
                              .sort((a, b) => a.sort_order - b.sort_order);
                            if (matched.length === 0) return null;

                            return (
                              <div key={phase.id} className="rounded-2xl border border-[#E6E2D8] bg-[#FAF9F5]/80 p-4">
                                <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                                  <div className="flex items-center gap-2">
                                    <span className="rounded-md bg-[#141413] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">
                                      {phase.number}
                                    </span>
                                    <span className="font-serif text-base font-semibold text-[#141413]">{phase.title}</span>
                                  </div>
                                  <span className="text-[11px] text-[#6B6860]">{phase.subtitle}</span>
                                </div>

                                <div className="space-y-2">
                                  {matched.map((cp) => {
                                    runningStepNo += 1;
                                    return renderStageRow(
                                      activePo,
                                      cp,
                                      runningStepNo,
                                      stageCounts[cp.stage_key]?.count || 0,
                                      totalSt
                                    );
                                  })}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </>
                    );
                  })()}

                  {/* Optional Stages & Custom Merchandising Stage Builder */}
                  <div className="rounded-2xl border border-dashed border-[#DAD5CA] bg-[#FAF9F5]/70 px-4 py-3.5">
                    <button
                      type="button"
                      onClick={() => setShowOptionalDrawer(!showOptionalDrawer)}
                      className="flex w-full items-center justify-between text-xs font-semibold text-[#57534E] hover:text-[#C96442]"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <Plus className="h-3.5 w-3.5" />
                        Optional stages not triggered by this PO ({disabledOptional.length}) or add a custom stage
                      </span>
                      {showOptionalDrawer ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                    </button>

                    {showOptionalDrawer && (
                      <div className="mt-3 space-y-3">
                        <div className="flex flex-wrap items-center gap-2">
                          {disabledOptional.map((cp) => (
                            <button
                              key={cp.id}
                              type="button"
                              onClick={() => patchDraft(activePo, { optKeys: [...d.optKeys, cp.stage_key] })}
                              className="inline-flex items-center gap-1 rounded-xl border border-[#E6E2D8] bg-white px-3 py-1.5 text-xs font-medium text-[#141413] hover:border-[#C96442] hover:text-[#C96442]"
                            >
                              <Plus className="h-3 w-3" /> {cp.stage_label}
                            </button>
                          ))}
                          <button
                            type="button"
                            onClick={() => setCustomFormOpen((v) => !v)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-[#1E1D1B] px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-[#32302D]"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            {customFormOpen ? "Close Custom Stage" : "Add Custom Stage"}
                          </button>
                        </div>

                        {customFormOpen && (
                          <div className="rounded-2xl border border-[#EED8CC] bg-white p-4 text-xs shadow-xs">
                            <div className="font-semibold text-[#161514]">Add Custom Merchandising Stage</div>
                            <p className="mt-0.5 text-[11px] text-[#8C8880]">
                              Insert a buyer-specific step anywhere between PO Intake and Test Sample Sent (e.g. right after Step 7 as Step 8).
                            </p>

                            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
                              <div>
                                <label className="text-[11px] font-semibold text-[#5B5852]">Stage Name</label>
                                <input
                                  value={customLabel}
                                  onChange={(e) => setCustomLabel(e.target.value)}
                                  placeholder="e.g. Buyer Seal Sample"
                                  className="mt-1 w-full rounded-xl border border-[#E6E2D8] bg-[#FAF9F6] px-3 py-2 text-xs text-[#161514] outline-none focus:border-[#D4673A] focus:bg-white"
                                />
                              </div>

                              <div>
                                <label className="text-[11px] font-semibold text-[#5B5852]">Place After Step</label>
                                <select
                                  value={customAfterKey}
                                  onChange={(e) => setCustomAfterKey(e.target.value)}
                                  className="mt-1 w-full rounded-xl border border-[#E6E2D8] bg-[#FAF9F6] px-3 py-2 text-xs font-medium text-[#161514] outline-none focus:border-[#D4673A] focus:bg-white"
                                >
                                  {uniqueCps
                                    .filter((c) => c.stage_key === "po_received" || isStageEnabled(c))
                                    .sort((a, b) => a.sort_order - b.sort_order)
                                    .map((c, idx) => (
                                      <option key={c.stage_key} value={c.stage_key}>
                                        After Step {idx} · {c.stage_label} (becomes Step {idx + 1})
                                      </option>
                                    ))}
                                </select>
                              </div>

                              <div>
                                <label className="text-[11px] font-semibold text-[#5B5852]">Planned Date (optional)</label>
                                <input
                                  type="date"
                                  value={customDate}
                                  onChange={(e) => setCustomDate(e.target.value)}
                                  className="mt-1 w-full rounded-xl border border-[#E6E2D8] bg-[#FAF9F6] px-3 py-2 text-xs font-medium text-[#161514] outline-none focus:border-[#D4673A] focus:bg-white"
                                />
                              </div>
                            </div>

                            <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                              <div className="flex flex-wrap items-center gap-4 text-[11px] text-[#5B5852]">
                                <label className="inline-flex cursor-pointer items-center gap-1.5">
                                  <input
                                    type="checkbox"
                                    checked={customReqPhoto}
                                    onChange={(e) => setCustomReqPhoto(e.target.checked)}
                                    className="accent-[#D4673A]"
                                  />
                                  Require proof photo
                                </label>
                                <label className="inline-flex cursor-pointer items-center gap-1.5">
                                  <input
                                    type="checkbox"
                                    checked={customIsSample}
                                    onChange={(e) => setCustomIsSample(e.target.checked)}
                                    className="accent-[#D4673A]"
                                  />
                                  Sample dispatch stage (Sent → Buyer Approved)
                                </label>
                              </div>

                              <button
                                type="button"
                                disabled={addingCustomStage}
                                onClick={() => handleAddCustomStage(activePo)}
                                className="inline-flex items-center gap-1.5 rounded-xl bg-[#D4673A] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#BE552B] disabled:opacity-50"
                              >
                                <Plus className="h-3.5 w-3.5" />
                                {addingCustomStage ? "Adding..." : "Insert Stage"}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Final Owner Action Footer with Mandatory Stage Dates Gate */}
                {(() => {
                  const totalStCount = stylesPreview.length || 1;
                  const stagePopCounts: Record<string, number> = {};
                  for (const st of stylesPreview) {
                    for (const sd of st.stage_dates_preview || []) {
                      if (sd.target_date || sd.sent_at || sd.completed_at) {
                        stagePopCounts[sd.stage_key] = (stagePopCounts[sd.stage_key] || 0) + 1;
                      }
                    }
                  }
                  const enabledNonIntake = uniqueCps.filter(
                    (c) => c.stage_key !== "po_received" && isStageEnabled(c)
                  );
                  const missingStages = d.clearImportedDates
                    ? []
                    : enabledNonIntake.filter((c) => {
                        const draftDate = (d.dates[c.stage_key] || "").trim();
                        if (draftDate) return false;
                        if (totalStCount > 1) {
                          return (stagePopCounts[c.stage_key] || 0) < totalStCount;
                        }
                        return !(c.target_date || "").trim();
                      });
                  const blockedByMissingDates = !d.clearImportedDates && missingStages.length > 0;

                  return (
                    <div className="space-y-3 border-t border-[#EFECE4] pt-5">
                      {blockedByMissingDates && (
                        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#F0D3BE] bg-[#FFF6EE] px-4 py-3 text-xs">
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-1.5 font-bold text-[#B5471F]">
                              <Lock className="h-3.5 w-3.5" />
                              Stage Deadlines Required Before Activating ({missingStages.length} missing)
                            </div>
                            <p className="text-[11px] text-[#7A5038]">
                              Missing target dates:{" "}
                              <strong>
                                {missingStages
                                  .slice(0, 5)
                                  .map((m) => m.stage_label)
                                  .join(", ")}
                                {missingStages.length > 5 ? ` +${missingStages.length - 5} more` : ""}
                              </strong>
                              . Fill them above, click Auto-Fill, or switch to &ldquo;Do NOT import dates (24h Staff Plan)&rdquo;.
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={suggestingPoDates}
                            onClick={() => handleSuggestPoDates(activePo)}
                            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[#DC5F30] px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-[#BE4F24] disabled:opacity-50"
                          >
                            <Sparkles className="h-3.5 w-3.5" />
                            {suggestingPoDates ? "Filling…" : "Auto-Fill Missing Dates"}
                          </button>
                        </div>
                      )}

                      {d.clearImportedDates && (
                        <div className="rounded-2xl border border-[#C7D2FE] bg-[#EEF2FF]/75 px-4 py-2.5 text-xs text-[#3730A3]">
                          <strong>Option 2 (24h Merchandiser Date Plan):</strong> Styles activate into the locked Step 0.5 planning gate — each assigned merchandiser enters or clicks <strong>Auto-Suggest Dates</strong> before Step 1 unlocks.
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <span className="text-xs text-[#6B6860]">
                          Approving moves <strong>{activePo.buyer_name} ({activePo.po_number})</strong> into Active Styles
                          {isNonCommercialDoc ? " for early sampling (0 ₹ Order Book until Commercial PO is linked)" : ", unlocks merchandising tasks, and syncs to Excel"}.
                        </span>
                        {isOwner ? (
                          <button
                            type="button"
                            disabled={blockedByMissingDates}
                            onClick={() => handleApprove(activePo)}
                            className={`rounded-xl px-6 py-2.5 text-xs font-semibold text-white transition ${
                              blockedByMissingDates
                                ? "cursor-not-allowed bg-[#C6BFB4]"
                                : d.clearImportedDates
                                  ? "bg-[#3730A3] hover:bg-[#2E278E]"
                                  : "bg-[#C96442] hover:bg-[#B55333]"
                            }`}
                          >
                            {d.clearImportedDates
                              ? "Approve & Assign 24h Date Plan to Merchandiser"
                              : "Approve PO & Start Tracking"}
                          </button>
                        ) : (
                          <span className="text-xs font-medium text-[#8A857C]">Waiting for Owner approval</span>
                        )}
                      </div>
                    </div>
                  );
                })()}
              </div>
            );
          })()}
        </>
      )}

      {/* Interactive Style Spec Inspector Modal (Pre-Approval Preview for any of the 19 extracted styles!) */}
      {activePo && inspectStyleId !== null && (() => {
        const d = getDraft(activePo);
        const stList = activePo.styles_preview || [];
        const stIdx = stList.findIndex((x) => x.id === inspectStyleId);
        const st = stIdx >= 0 ? stList[stIdx] : null;
        if (!st) return null;
        const specChart = activePo.size_spec_chart || [];
        const pageNum = inspectStylePage || st.linked_pages?.[0] || 1;
        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#141413]/55 p-3 backdrop-blur-xs sm:p-6"
            onClick={() => setInspectStyleId(null)}
          >
            <div
              className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl border border-white/85 bg-[#FAF8F4] shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#ECEAE4] bg-white/90 px-5 py-4">
                <div className="flex min-w-0 items-center gap-3">
                  <div className="wt-garment-frame flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl p-1">
                    {st.thumbnail_url ? (
                      <img src={mediaUrl(st.thumbnail_url)} alt={st.style_name} className="h-full w-full object-contain" />
                    ) : (
                      <span className="text-[10px] font-bold text-[#9A968E]">{st.style_code.slice(0, 6)}</span>
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="font-bold uppercase tracking-wider text-[#DC5F30]">{st.style_code}</span>
                      <span className="rounded-full bg-[#EDF3EE] px-2 py-0.5 text-[10px] font-semibold text-[#3F6951]">
                        Style {stIdx + 1} of {stList.length}
                      </span>
                      {st.spec_status === "sketch_only" && (
                        <span className="rounded-full bg-[#FEF9EC] px-2 py-0.5 text-[10px] font-semibold text-[#9A6B12]">
                          Sketch Only (BOM Pending)
                        </span>
                      )}
                      {st.sample_size && (
                        <span className="rounded-full bg-[#F6F5F2] px-2 py-0.5 text-[10px] font-semibold text-[#5B5852]">
                          Sample Size: {st.sample_size}
                        </span>
                      )}
                    </div>
                    <h3 className="truncate font-serif text-lg font-semibold text-[#161514]">{st.style_name}</h3>
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  {stList.length > 1 && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          const prev = stList[(stIdx - 1 + stList.length) % stList.length];
                          setInspectStyleId(prev.id);
                          setInspectStylePage(prev.linked_pages?.[0] ?? 1);
                        }}
                        className="inline-flex items-center gap-1 rounded-xl border border-[#E6E2D8] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#5B5852] hover:border-[#DC5F30] hover:text-[#DC5F30]"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" /> Prev
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const next = stList[(stIdx + 1) % stList.length];
                          setInspectStyleId(next.id);
                          setInspectStylePage(next.linked_pages?.[0] ?? 1);
                        }}
                        className="inline-flex items-center gap-1 rounded-xl border border-[#E6E2D8] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#5B5852] hover:border-[#DC5F30] hover:text-[#DC5F30]"
                      >
                        Next <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setInspectStyleId(null)}
                    className="rounded-xl border border-[#E6E2D8] bg-white p-1.5 text-[#5B5852] hover:text-[#161514]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="grid flex-1 grid-cols-1 gap-4 overflow-y-auto p-5 text-xs lg:grid-cols-12">
                {/* Left 5 cols: Full Fabric Summary + Garment Flat / PDF Page */}
                <div className="space-y-4 lg:col-span-5">
                  <div className="rounded-2xl border border-[#ECEAE4] bg-white p-4">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="font-semibold text-[#161514]">Garment Flat &amp; Tech Pack Sheet</span>
                      {activePo.has_stored_pdf && (
                        <a
                          href={api.poPdfUrl(activePo.id)}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#DC5F30] hover:underline"
                        >
                          Open PDF <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                    <div className="wt-garment-frame flex max-h-[300px] items-center justify-center overflow-hidden rounded-xl p-2">
                      {activePo.has_stored_pdf && (st.linked_pages?.length || 0) > 0 ? (
                        <img
                          src={api.poPdfPageUrl(activePo.id, pageNum)}
                          alt={`${st.style_code} page ${pageNum}`}
                          className="max-h-[280px] w-auto object-contain"
                        />
                      ) : st.thumbnail_url ? (
                        <img
                          src={mediaUrl(st.thumbnail_url)}
                          alt={st.style_name}
                          className="max-h-[260px] w-auto object-contain"
                        />
                      ) : (
                        <div className="py-12 text-[#8C8880]">No flat preview extracted</div>
                      )}
                    </div>
                    {activePo.has_stored_pdf && (st.linked_pages?.length || 0) > 1 && (
                      <div className="mt-2.5 flex flex-wrap gap-1">
                        {st.linked_pages!.map((pn) => (
                          <button
                            key={pn}
                            type="button"
                            onClick={() => setInspectStylePage(pn)}
                            className={`rounded-lg px-2 py-0.5 text-[10px] font-semibold ${
                              pageNum === pn ? "bg-[#DC5F30] text-white" : "bg-[#F6F5F2] text-[#5B5852] hover:bg-[#FFF3EC]"
                            }`}
                          >
                            Page {pn}
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="mt-3 space-y-1.5 border-t border-[#F2F0EB] pt-3 text-[11px] text-[#5B5852]">
                      <div><strong className="text-[#161514]">Fabric:</strong> {st.fabric_description || "Pending"}</div>
                      {st.total_pieces > 0 && (
                        <div>
                          <strong className="text-[#161514]">Qty &amp; Value:</strong>{" "}
                          {st.total_pieces.toLocaleString()} pcs
                          {st.fob_price ? ` · ${formatMoney(st.fob_price, activePo.currency)}/pc` : ""}
                          {st.total_value > 0 ? ` (${formatMoney(st.total_value, activePo.currency)})` : ""}
                        </div>
                      )}
                      {st.shipment_date && (
                        <div><strong className="text-[#161514]">Shipment / ETD:</strong> {st.shipment_date}</div>
                      )}
                      {st.requested_shipment_window && (
                        <div><strong className="text-[#161514]">Requested Window:</strong> {st.requested_shipment_window}</div>
                      )}
                      {st.wgr && (
                        <div><strong className="text-[#161514]">WGR / Dept:</strong> {st.wgr}</div>
                      )}
                      {st.shared_fabric_ref && (
                        <div><strong className="text-[#161514]">Shared Fabric Ref:</strong> {st.shared_fabric_ref}</div>
                      )}
                      {st.packaging_notes && (
                        <div className="rounded-lg bg-[#FFF8F4] px-2.5 py-1.5 text-[#9A421A]">
                          <strong className="text-[#161514]">Wiinvel Packing Notes:</strong> {st.packaging_notes}
                        </div>
                      )}
                      {(st.colors?.length || 0) > 0 && (
                        <div><strong className="text-[#161514]">Colors:</strong> {st.colors!.join(", ")}</div>
                      )}
                      {(st.sizes?.length || 0) > 0 && (
                        <div><strong className="text-[#161514]">Sizes:</strong> {st.sizes!.join(", ")}</div>
                      )}
                      {st.licensor && (
                        <div><strong className="text-[#161514]">Licensor:</strong> {st.licensor}{st.license_name ? ` · ${st.license_name}` : ""}</div>
                      )}
                    </div>
                  </div>

                  {/* Buyer Inputs Readiness (PO, PDM, Artwork, Lay-out, Main Label, Trims) */}
                  {st.inputs_readiness && Object.keys(st.inputs_readiness).length > 0 && (
                    <div className="rounded-2xl border border-[#ECEAE4] bg-white p-4">
                      <div className="mb-2 font-semibold text-[#161514]">Buyer Inputs Readiness</div>
                      <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                        {[
                          ["po", "PO"],
                          ["pdm", "PDM / Spec"],
                          ["artwork", "Artwork"],
                          ["layout", "Lay-out"],
                          ["main_label", "Main Label"],
                          ["trims_details", "Trims"],
                        ].map(([k, lbl]) => {
                          const item = (st.inputs_readiness as unknown as Record<string, { status?: string; note?: string }>)?.[k];
                          if (!item) return null;
                          const stVal = (item.status || "pending").toLowerCase();
                          const badgeCls =
                            stVal === "recd"
                              ? "bg-[#EDF3EE] text-[#2E5E42]"
                              : stVal === "test_copy"
                              ? "bg-[#FEF9EC] text-[#9A6B12]"
                              : stVal === "na"
                              ? "bg-[#F4F2EC] text-[#6B6860]"
                              : "bg-[#FBF1F0] text-[#9E4742]";
                          return (
                            <div key={k} className="flex items-center justify-between gap-1 rounded-lg border border-[#F2F0EB] bg-[#FAF9F6] px-2.5 py-1.5">
                              <span className="font-medium text-[#3A3733]">{lbl}</span>
                              <span className={`rounded-full px-2 py-0.5 text-[9px] font-bold uppercase ${badgeCls}`}>
                                {stVal === "recd" ? "Recd" : stVal === "test_copy" ? "Test Copy" : stVal === "na" ? "N/A" : "Pending"}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {(st.revision_comments?.length || 0) > 0 && (
                    <div className="rounded-2xl border border-[#C7D2FE] bg-[#EEF2FF]/70 p-4">
                      <div className="font-semibold text-[#3730A3]">PLM Revision Notes</div>
                      <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[11px] text-[#3730A3]">
                        {st.revision_comments!.map((rc, i) => (
                          <li key={i}>{rc}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>

                {/* Right 7 cols: Extracted Dates, Components, Trims BOM, Artwork & Print Specs, Safety Checklist */}
                <div className="space-y-4 lg:col-span-7">
                  {/* Extracted Merchandising Dates & Optional Factory Schedule (Pre-Approval Preview!) */}
                  {((st.stage_dates_preview?.some(
                    (sd) => sd.target_date || sd.sent_at || sd.completed_at || (sd.round_log?.length || 0) > 0 || sd.status === "not_applicable" || sd.status === "awaiting_details"
                  )) ||
                    (st.factory_schedule && Object.keys(st.factory_schedule).length > 0)) && (
                    <div className="rounded-2xl border border-[#DCEAE1] bg-white p-4">
                      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-[#161514]">
                          <Calendar className="h-3.5 w-3.5 text-[#3F6951]" />
                          Extracted Merchandising Schedule ({st.style_code})
                        </span>
                        {d.clearImportedDates && (
                          <span className="rounded-full bg-[#FFF4EE] px-2 py-0.5 text-[10px] font-semibold text-[#C25427]">
                            Will be cleared on approval (&quot;Do NOT import dates&quot; is ON)
                          </span>
                        )}
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {(st.stage_dates_preview || [])
                          .filter(
                            (sd) =>
                              sd.target_date ||
                              sd.sent_at ||
                              sd.completed_at ||
                              (sd.round_log?.length || 0) > 0 ||
                              sd.status === "not_applicable" ||
                              sd.status === "awaiting_details"
                          )
                          .map((sd) => (
                            <div
                              key={sd.stage_key}
                              className="rounded-xl border border-[#F2F0EB] bg-[#FAF9F6] px-3 py-2"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-[#161514]">{sd.stage_label}</span>
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold tabular-nums ${
                                    sd.status === "approved"
                                      ? "bg-[#EDF3EE] text-[#2E5E42]"
                                      : sd.status === "waiting_external"
                                      ? "bg-[#FEF9EC] text-[#9A6B12]"
                                      : sd.status === "not_applicable"
                                      ? "bg-[#F4F2EC] text-[#6B6860]"
                                      : "bg-white text-[#3A3733] ring-1 ring-[#E6E2D8]"
                                  }`}
                                >
                                  {sd.status === "not_applicable"
                                    ? "N/A"
                                    : sd.status === "awaiting_details"
                                    ? "A/W Details"
                                    : sd.target_date
                                    ? sd.target_date.slice(0, 10)
                                    : sd.timing_label || sd.status}
                                </span>
                              </div>
                              {(sd.round_log?.length || 0) > 0 && (
                                <div className="mt-1.5 flex flex-wrap gap-1">
                                  {sd.round_log!.map((rl, ridx) => (
                                    <span
                                      key={ridx}
                                      className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase ${
                                        rl.event === "approved"
                                          ? "bg-[#EDF3EE] text-[#2E5E42]"
                                          : rl.event === "commented"
                                          ? "bg-[#FEF9EC] text-[#9A6B12]"
                                          : "bg-[#EEF2FF] text-[#3730A3]"
                                      }`}
                                    >
                                      {rl.label} {rl.date || rl.raw_date || ""}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                          ))}
                      </div>

                      {st.factory_schedule && Object.keys(st.factory_schedule).length > 0 && (
                        <div className="mt-3 border-t border-[#F2F0EB] pt-3">
                          <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-[#8C8880]">
                            Optional Factory Schedule (From Sheet · Reference Only)
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {Object.entries(st.factory_schedule).map(([fk, fv]) => (
                              <span
                                key={fk}
                                className="rounded-lg border border-[#ECEAE4] bg-[#FAF9F6] px-2 py-1 text-[10px] text-[#3A3733] tabular-nums"
                              >
                                <strong className="uppercase text-[#64615B]">{fk.replace(/_/g, " ")}:</strong> {fv}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="rounded-2xl border border-[#ECEAE4] bg-white p-4">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="font-semibold text-[#161514]">Components &amp; Fabrics ({st.components?.length || 0})</span>
                    </div>
                    {(st.components?.length || 0) === 0 ? (
                      <p className="text-[#8C8880]">No component breakdown parsed yet (sketch-only or single fabric).</p>
                    ) : (
                      <div className="space-y-2">
                        {st.components!.map((c, i) => (
                          <div key={i} className="rounded-xl border border-[#F2F0EB] bg-[#FAF9F6] px-3 py-2">
                            <div className="font-semibold text-[#161514]">{c.name || `Component ${i + 1}`}</div>
                            <div className="text-[11px] text-[#5B5852]">
                              {[c.fabric, c.gsm, c.notes].filter(Boolean).join(" · ")}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="rounded-2xl border border-[#ECEAE4] bg-white p-4">
                    <div className="mb-2 font-semibold text-[#161514]">
                      Artwork, Print Measurements &amp; Pantone TCX ({st.artwork_specs?.length || 0})
                    </div>
                    {(st.artwork_specs?.length || 0) === 0 ? (
                      <p className="text-[#8C8880]">No artwork specs parsed for this style yet.</p>
                    ) : (
                      <div className="space-y-2">
                        {st.artwork_specs!.map((a, i) => (
                          <div key={i} className="rounded-xl border border-[#F2F0EB] bg-[#FAF9F6] px-3 py-2">
                            <div className="flex flex-wrap items-center justify-between gap-1">
                              <span className="font-semibold text-[#161514]">{a.placement || a.combo || `Artwork ${i + 1}`}</span>
                              <div className="flex items-center gap-1">
                                {a.source === "gemini_vision" && (
                                  <span className="rounded-full bg-[#FFF3EC] px-2 py-0.5 text-[9px] font-semibold text-[#C25427]">
                                    Gemini Vision
                                  </span>
                                )}
                                {a.page_number && (
                                  <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-semibold text-[#5B5852]">
                                    p.{a.page_number}
                                  </span>
                                )}
                              </div>
                            </div>
                            {a.print_type && <div className="mt-0.5 font-medium text-[#DC5F30]">{a.print_type}</div>}
                            <div className="mt-1 flex flex-wrap gap-1.5 text-[10px]">
                              {a.dimensions && <span className="rounded bg-[#FFF3EC] px-2 py-0.5 font-semibold text-[#C25427]">Size: {a.dimensions}</span>}
                              {a.placement_measurements && <span className="rounded bg-[#EDF3EE] px-2 py-0.5 font-semibold text-[#2F5941]">Placement: {a.placement_measurements}</span>}
                            </div>
                            {(a.print_colors?.length || 0) > 0 && (
                              <div className="mt-1 flex flex-wrap gap-1">
                                {a.print_colors!.map((pc, j) => (
                                  <span key={j} className="rounded-full bg-white px-2 py-0.5 text-[10px] text-[#5B5852] ring-1 ring-[#ECEAE4]">
                                    {pc.color_name}{pc.pantone_code ? ` (${pc.pantone_code})` : ""}
                                  </span>
                                ))}
                              </div>
                            )}
                            {a.notes && <div className="mt-1 text-[11px] text-[#64615B]">{a.notes}</div>}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <div className="rounded-2xl border border-[#ECEAE4] bg-white p-4">
                      <div className="mb-2 font-semibold text-[#161514]">Trims &amp; Labels BOM ({st.trims_bom?.length || 0})</div>
                      {(st.trims_bom?.length || 0) === 0 ? (
                        <p className="text-[#8C8880]">No trims BOM items listed.</p>
                      ) : (
                        <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                          {st.trims_bom!.map((t, i) => (
                            <div key={i} className="rounded-lg border border-[#F2F0EB] bg-[#FAF9F6] px-2.5 py-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-[#161514]">{t.description}</span>
                                {t.code && <span className="shrink-0 font-mono text-[10px] text-[#8C8880]">{t.code}</span>}
                              </div>
                              {(t.position || t.notes) && (
                                <div className="text-[10px] text-[#64615B]">{[t.position, t.notes].filter(Boolean).join(" · ")}</div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="rounded-2xl border border-[#ECEAE4] bg-white p-4">
                      <div className="mb-2 flex items-center gap-1.5 font-semibold text-[#161514]">
                        <ShieldCheck className="h-3.5 w-3.5 text-[#3F6951]" />
                        Safety &amp; Testing Rules ({st.compliance_checklist?.length || 0})
                      </div>
                      {(st.compliance_checklist?.length || 0) === 0 ? (
                        <p className="text-[#8C8880]">No style-specific compliance rules listed.</p>
                      ) : (
                        <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                          {st.compliance_checklist!.map((cr, i) => (
                            <div key={i} className="rounded-lg border border-[#F2F0EB] bg-[#FAF9F6] px-2.5 py-1.5">
                              <div className="font-semibold text-[#161514]">{cr.title}</div>
                              <div className="mt-0.5 text-[10px] text-[#5B5852]">{cr.detail}</div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {specChart.length > 0 && (
                    <div className="rounded-2xl border border-[#ECEAE4] bg-white p-4">
                      <div className="mb-2 flex items-center gap-1.5 font-semibold text-[#161514]">
                        <FileText className="h-3.5 w-3.5 text-[#DC5F30]" />
                        Garment Measurement Chart ({specChart.length} points)
                      </div>
                      <div className="max-h-44 overflow-auto">
                        <table className="w-full text-left text-[11px]">
                          <thead>
                            <tr className="border-b border-[#ECEAE4] text-[10px] font-bold uppercase text-[#5B5852]">
                              {Object.keys(specChart[0]).map((col) => (
                                <th key={col} className="px-2 py-1.5">{col}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#F4F2ED]">
                            {specChart.slice(0, 12).map((row, ri) => (
                              <tr key={ri}>
                                {Object.keys(specChart[0]).map((col) => (
                                  <td key={col} className="px-2 py-1 text-[#3A3733]">{row[col]}</td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Side-by-Side Gemini Vision OCR Proof Modal (Compare Extracted Measurements Directly Against PDF Page!) */}
      {activePo && inspectVisionIdx !== null && (() => {
        const list = activePo.vision_specs_preview || [];
        const vp = list[inspectVisionIdx];
        if (!vp) return null;
        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#141413]/55 p-3 backdrop-blur-xs sm:p-6"
            onClick={() => setInspectVisionIdx(null)}
          >
            <div
              className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl border border-white/85 bg-[#FAF8F4] shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#ECEAE4] bg-white/90 px-5 py-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#FFF3EC] px-2.5 py-0.5 font-semibold text-[#C25427]">
                      <Sparkles className="h-3 w-3" /> Gemini Vision OCR Proof
                    </span>
                    <span className="font-semibold text-[#5B5852]">
                      Item {inspectVisionIdx + 1} of {list.length}
                    </span>
                    {vp.page_number && (
                      <span className="rounded-full bg-[#F6F5F2] px-2 py-0.5 font-semibold text-[#161514]">
                        Source: PDF Page {vp.page_number}
                      </span>
                    )}
                  </div>
                  <h3 className="mt-0.5 font-serif text-lg font-semibold text-[#161514]">
                    {vp.placement || vp.combo || `Visual Print ${inspectVisionIdx + 1}`}
                  </h3>
                </div>

                <div className="flex items-center gap-1.5">
                  {list.length > 1 && (
                    <>
                      <button
                        type="button"
                        onClick={() => setInspectVisionIdx((inspectVisionIdx - 1 + list.length) % list.length)}
                        className="inline-flex items-center gap-1 rounded-xl border border-[#E6E2D8] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#5B5852] hover:border-[#DC5F30] hover:text-[#DC5F30]"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" /> Prev
                      </button>
                      <button
                        type="button"
                        onClick={() => setInspectVisionIdx((inspectVisionIdx + 1) % list.length)}
                        className="inline-flex items-center gap-1 rounded-xl border border-[#E6E2D8] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#5B5852] hover:border-[#DC5F30] hover:text-[#DC5F30]"
                      >
                        Next <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setInspectVisionIdx(null)}
                    className="rounded-xl border border-[#E6E2D8] bg-white p-1.5 text-[#5B5852] hover:text-[#161514]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="grid flex-1 grid-cols-1 gap-4 overflow-y-auto p-5 text-xs lg:grid-cols-12">
                {/* Left 7 cols: Actual Rendered Tech Pack Page */}
                <div className="flex flex-col rounded-2xl border border-[#ECEAE4] bg-white p-4 lg:col-span-7">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="font-semibold text-[#161514]">
                      Original Tech Pack Page {vp.page_number || 1}
                    </span>
                    {activePo.has_stored_pdf && (
                      <a
                        href={api.poPdfUrl(activePo.id)}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#DC5F30] hover:underline"
                      >
                        Open Full PDF <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                  <div className="flex flex-1 items-center justify-center overflow-auto rounded-xl border border-[#F2F0EB] bg-[#FAF9F6] p-2">
                    {activePo.has_stored_pdf && vp.page_number ? (
                      <img
                        src={api.poPdfPageUrl(activePo.id, vp.page_number)}
                        alt={`Tech pack page ${vp.page_number}`}
                        className="max-h-[58vh] w-auto rounded object-contain shadow-xs"
                      />
                    ) : (
                      <div className="py-16 text-[#8C8880]">PDF page image preview not available for this entry.</div>
                    )}
                  </div>
                </div>

                {/* Right 5 cols: Structured Extracted Details */}
                <div className="space-y-3 lg:col-span-5">
                  <div className="rounded-2xl border border-[#ECEAE4] bg-white p-4 space-y-3">
                    <div className="font-semibold text-[#161514]">Extracted Print &amp; Placement Spec</div>

                    {vp.style_code && (
                      <div className="rounded-xl bg-[#FAF9F6] px-3 py-2">
                        <div className="text-[10px] font-semibold uppercase text-[#8C8880]">Linked Style</div>
                        <div className="mt-0.5 font-semibold text-[#161514]">
                          {vp.style_code}{vp.style_name ? ` — ${vp.style_name}` : ""}
                        </div>
                      </div>
                    )}

                    <div className="rounded-xl bg-[#FAF9F6] px-3 py-2">
                      <div className="text-[10px] font-semibold uppercase text-[#8C8880]">Print Technique / Graphic</div>
                      <div className="mt-0.5 font-semibold text-[#DC5F30]">{vp.print_type || "Visual Graphic / Print"}</div>
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div className="rounded-xl border border-[#F2D5C5] bg-[#FFF8F4] px-3 py-2">
                        <div className="text-[10px] font-semibold uppercase text-[#A84820]">Print Dimensions</div>
                        <div className="mt-0.5 font-semibold text-[#161514]">
                          {vp.dimensions || "Not explicitly printed on sheet"}
                        </div>
                      </div>
                      <div className="rounded-xl border border-[#C6DFCF] bg-[#F2F8F4] px-3 py-2">
                        <div className="text-[10px] font-semibold uppercase text-[#2F5941]">Placement Distance</div>
                        <div className="mt-0.5 font-semibold text-[#161514]">
                          {vp.placement_measurements || "See diagram callout"}
                        </div>
                      </div>
                    </div>

                    {vp.artwork_ref && (
                      <div className="rounded-xl bg-[#FAF9F6] px-3 py-2">
                        <div className="text-[10px] font-semibold uppercase text-[#8C8880]">Artwork File / Reference</div>
                        <div className="mt-0.5 font-mono font-semibold text-[#161514]">{vp.artwork_ref}</div>
                      </div>
                    )}

                    {(vp.print_colors?.length || 0) > 0 && (
                      <div>
                        <div className="mb-1.5 text-[10px] font-semibold uppercase text-[#8C8880]">
                          Ink &amp; Pantone Colors ({vp.print_colors!.length})
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {vp.print_colors!.map((pc, i) => (
                            <span
                              key={i}
                              className="rounded-full border border-[#E6E2D8] bg-[#FAF9F6] px-2.5 py-1 text-[11px] font-medium text-[#161514]"
                            >
                              {pc.color_name}{pc.pantone_code ? ` · ${pc.pantone_code}` : ""}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {vp.notes && (
                      <div className="rounded-xl bg-[#FAF9F6] px-3 py-2">
                        <div className="text-[10px] font-semibold uppercase text-[#8C8880]">Visual Notes</div>
                        <p className="mt-0.5 leading-relaxed text-[#4A4742]">{vp.notes}</p>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Password-Protected PDF Unlock Modal */}
      {lockedFile && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#141413]/50 p-4">
          <div className="w-full max-w-md rounded-2xl border border-[#E6E2D8] bg-white p-6 shadow-xl">
            <div className="flex items-center gap-2 text-[#C96442]">
              <Lock className="h-5 w-5" />
              <h3 className="font-serif text-xl font-semibold text-[#141413]">Password-Protected PDF</h3>
            </div>
            <p className="mt-1.5 text-xs text-[#6B6860]">
              <strong>{lockedFile.name}</strong> is encrypted by the buyer. Enter the password to unlock and extract it cleanly.
            </p>
            {pdfPassError && (
              <div className="mt-3 rounded-lg bg-[#FBF1F0] px-3 py-2 text-xs font-semibold text-[#9E4742]">
                {pdfPassError}
              </div>
            )}
            <input
              type="password"
              autoFocus
              value={pdfPassword}
              onChange={(e) => setPdfPassword(e.target.value)}
              placeholder="Enter PDF password..."
              className="mt-4 w-full rounded-xl border border-[#E6E2D8] bg-[#FAF9F5] px-3.5 py-2.5 text-sm outline-none focus:border-[#C96442]"
            />
            <div className="mt-5 flex justify-end gap-2 text-xs">
              <button
                onClick={() => {
                  setLockedFile(null);
                  setPdfPassword("");
                  setPdfPassError("");
                }}
                className="px-3 py-2 text-[#6B6860]"
              >
                Cancel
              </button>
              <button
                disabled={!pdfPassword || uploading}
                onClick={() => handleUpload(lockedFile, pdfPassword)}
                className="rounded-xl bg-[#C96442] px-4 py-2 font-semibold text-white hover:bg-[#B55333] disabled:opacity-50"
              >
                {uploading ? "Unlocking..." : "Unlock & Import"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
