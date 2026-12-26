export interface TemplateVariables {
  SUPPLIER_CONTACT: string;
  SUPPLIER_NAME: string;
  PO_NUMBER: string;
  ITEM_NAME: string;
  QUANTITY: string;
  UNIT: string;
  EXPECTED_DATE: string;
  REVISED_DATE: string;
  DESTINATION_FACILITY: string;
  DAYS_COVERAGE: string;
  TOTAL_VALUE: string;
  SKU: string;
}

/**
 * Safe single-pass placeholder substitution engine (no eval/code execution).
 */
export function renderTemplateText(template: string, vars: TemplateVariables): string {
  return template.replace(/\{([A-Z0-9_]+)\}/g, (match, key: string) => {
    if (key in vars) {
      return vars[key as keyof TemplateVariables];
    }
    return match;
  });
}
