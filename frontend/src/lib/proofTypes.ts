export interface ProofTypeOption {
  value: string;
  label: string;
}

const STAGE_PROOF_OPTIONS: Record<string, ProofTypeOption[]> = {
  lab_dip: [
    { value: "lab_dip_sheet", label: "Lab Dip Sheet / Shade Card" },
    { value: "lightbox_shade", label: "Light-Box Shade Photo (D65 / TL84)" },
    { value: "lab_dip_resubmission", label: "Lab Dip Option A/B/C Swatches" },
    { value: "courier_slip", label: "Courier Slip / AWB" },
    { value: "buyer_approval_mail", label: "Buyer Shade Approval Screenshot" },
  ],
  strike_off: [
    { value: "strike_off_swatch", label: "Strike-Off Swatch Photo" },
    { value: "print_measurement_ruler", label: "Print Size & Placement Ruler Photo" },
    { value: "pantone_tcx_match", label: "Pantone TCX Comparison Photo" },
    { value: "wash_rub_test", label: "Wash / Rub Fastness Test Photo" },
    { value: "courier_slip", label: "Courier Slip / AWB" },
  ],
  fit_sample: [
    { value: "fit_garment_front_back", label: "Stitched Fit Garment (Front & Back)" },
    { value: "measurement_spec_check", label: "Measurement Spec Check Photo" },
    { value: "fit_comment_sheet", label: "Fit Comment / Spec Sheet" },
    { value: "courier_slip", label: "Courier Slip / AWB" },
  ],
  trims_labels: [
    { value: "trim_card_board", label: "Trim Card / Swatch Board" },
    { value: "main_care_label", label: "Main & Care Label Photo" },
    { value: "hangtag_barcode", label: "Hangtag / Barcode Sticker Photo" },
    { value: "snaps_buttons_card", label: "Snap / Button / Zipper Card" },
    { value: "courier_slip", label: "Courier Slip / AWB" },
  ],
  embroidery_approval: [
    { value: "embroidery_swatch", label: "Embroidery / Appliqué Swatch Photo" },
    { value: "thread_shade_card", label: "Embroidery Thread Shade Card" },
    { value: "fusible_backing_photo", label: "Backside Fusible Backing Photo" },
    { value: "courier_slip", label: "Courier Slip / AWB" },
  ],
  washing_approval: [
    { value: "wash_panel_before_after", label: "Before / After Wash Swatch Photo" },
    { value: "wash_recipe_card", label: "Wash Recipe / Handfeel Card" },
    { value: "courier_slip", label: "Courier Slip / AWB" },
  ],
  yarn_buy: [
    { value: "yarn_dc_invoice", label: "Yarn Mill DC / Invoice Photo" },
    { value: "yarn_lot_cone_sticker", label: "Yarn Lot & Cone Label Photo" },
    { value: "yarn_inward_register", label: "Yarn Inward Weighbridge Slip" },
    { value: "yarn_test_report", label: "Yarn Count / Quality Report" },
  ],
  knitting_complete: [
    { value: "knitting_dc_photo", label: "Knitting Mill DC Photo" },
    { value: "greige_roll_gsm", label: "Greige Fabric Roll & GSM Check" },
    { value: "knitting_quality_slip", label: "Knitting Inspection / Machine Slip" },
  ],
  dyeing_complete: [
    { value: "dyeing_shade_band", label: "Dyeing Batch / Shade Band Card" },
    { value: "dyeing_dc_photo", label: "Dyeing Unit DC Photo" },
    { value: "lot_continuity_card", label: "Lot-to-Lot Shade Continuity Card" },
    { value: "shrinkage_fastness", label: "Shrinkage / Colour Fastness Check" },
  ],
  fabric_inhouse: [
    { value: "fabric_inward_dc", label: "Fabric Inward DC & Roll Stack Photo" },
    { value: "four_point_report", label: "4-Point Inspection & GSM Report" },
    { value: "compacting_finish_slip", label: "Compacting / Finishing Slip" },
  ],
  pp_sample: [
    { value: "pp_garment_finished", label: "Finished PP Garment (Front & Back)" },
    { value: "pp_spec_trim_check", label: "PP Measurement & Trim Check Photo" },
    { value: "pp_size_set", label: "PP Size-Set / Bulk Fabric Confirmation" },
    { value: "courier_slip", label: "Courier Slip / AWB" },
  ],
  photo_sample: [
    { value: "photo_sample_garment", label: "Photo Sample Finished Garment" },
    { value: "pressed_detail_photo", label: "Ironed & Pressed Finish Detail" },
    { value: "courier_slip", label: "Courier Slip / AWB" },
  ],
  ship_sample: [
    { value: "gold_seal_sample", label: "Gold Seal / Shipping Sample Photo" },
    { value: "packed_polybag_carton", label: "Polybag, Hangtag & Carton Photo" },
    { value: "courier_slip", label: "Courier Slip / AWB" },
  ],
  testing_sample: [
    { value: "lab_trf_form", label: "Lab Test Request Form (TRF)" },
    { value: "lab_sample_receipt", label: "Testing Lab Handover / Receipt" },
    { value: "test_report_pass", label: "Pull / Chemical / Wash Test Report" },
    { value: "courier_slip", label: "Courier Slip / AWB" },
  ],
  nominated_lab_docs: [
    { value: "lab_certificate", label: "Oeko-Tex / RSL / Lab Certificate" },
    { value: "lab_trf_form", label: "Nominated Lab TRF Submission" },
    { value: "buyer_approval_mail", label: "Compliance Portal Confirmation" },
  ],
  sales_confirmation: [
    { value: "signed_sales_contract", label: "Signed Sales Confirmation / Contract" },
    { value: "buyer_approval_mail", label: "Buyer Confirmation Email Screenshot" },
  ],
};

const DEFAULT_PROOF_OPTIONS: ProofTypeOption[] = [
  { value: "process_photo", label: "Stage Process / Proof Photo" },
  { value: "dc_photo", label: "Delivery Challan (DC) Photo" },
  { value: "fabric_photo", label: "Fabric / Garment Inspection Photo" },
  { value: "courier_slip", label: "Courier Slip / AWB" },
];

export function getProofTypesForStage(stageKey?: string, stageLabel?: string): ProofTypeOption[] {
  const key = (stageKey || "").trim().toLowerCase();
  if (key && STAGE_PROOF_OPTIONS[key]) {
    return STAGE_PROOF_OPTIONS[key];
  }
  const lbl = (stageLabel || "").toLowerCase();
  if (lbl.includes("lab dip")) return STAGE_PROOF_OPTIONS.lab_dip;
  if (lbl.includes("strike")) return STAGE_PROOF_OPTIONS.strike_off;
  if (lbl.includes("fit")) return STAGE_PROOF_OPTIONS.fit_sample;
  if (lbl.includes("trim") || lbl.includes("label")) return STAGE_PROOF_OPTIONS.trims_labels;
  if (lbl.includes("embroid") || lbl.includes("appliqu")) return STAGE_PROOF_OPTIONS.embroidery_approval;
  if (lbl.includes("wash")) return STAGE_PROOF_OPTIONS.washing_approval;
  if (lbl.includes("yarn")) return STAGE_PROOF_OPTIONS.yarn_buy;
  if (lbl.includes("knit")) return STAGE_PROOF_OPTIONS.knitting_complete;
  if (lbl.includes("dye")) return STAGE_PROOF_OPTIONS.dyeing_complete;
  if (lbl.includes("fabric")) return STAGE_PROOF_OPTIONS.fabric_inhouse;
  if (lbl.includes("pp ") || lbl.includes("pre-prod")) return STAGE_PROOF_OPTIONS.pp_sample;
  if (lbl.includes("photo")) return STAGE_PROOF_OPTIONS.photo_sample;
  if (lbl.includes("ship") || lbl.includes("gold seal")) return STAGE_PROOF_OPTIONS.ship_sample;
  if (lbl.includes("test") || lbl.includes("lab")) return STAGE_PROOF_OPTIONS.testing_sample;
  return DEFAULT_PROOF_OPTIONS;
}

export function formatProofTypeLabel(rawValue?: string): string {
  if (!rawValue) return "Proof";
  for (const opts of Object.values(STAGE_PROOF_OPTIONS)) {
    const hit = opts.find((o) => o.value === rawValue);
    if (hit) return hit.label;
  }
  const hitDef = DEFAULT_PROOF_OPTIONS.find((o) => o.value === rawValue);
  if (hitDef) return hitDef.label;
  return rawValue.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}
