import { validate, IsOptional, IsUUID, ArrayMaxSize } from "class-validator";
import {
  MAX_HIDDEN_DOCUMENT_IDS,
  parseHiddenDocumentIds,
} from "./hiddenDocumentIds";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

describe("parseHiddenDocumentIds", () => {
  it("returns undefined for unset or blank values", () => {
    expect(parseHiddenDocumentIds(undefined)).toBeUndefined();
    expect(parseHiddenDocumentIds("")).toBeUndefined();
    expect(parseHiddenDocumentIds(" , ,")).toBeUndefined();
  });

  it("trims, skips empty entries and merges duplicates", () => {
    expect(parseHiddenDocumentIds(` ${A} ,, ${B},${A},`)).toEqual([A, B]);
  });

  it("keeps invalid entries for the validation to reject", async () => {
    class Probe {
      @IsOptional()
      @IsUUID("all", { each: true })
      @ArrayMaxSize(MAX_HIDDEN_DOCUMENT_IDS)
      ids = parseHiddenDocumentIds(`${A},not-a-uuid`);
    }
    expect(await validate(new Probe())).toHaveLength(1);
  });
});
