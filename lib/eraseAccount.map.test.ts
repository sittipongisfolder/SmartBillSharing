import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import mongoose, { Schema } from "mongoose";

vi.mock("cloudinary", () => ({ v2: { config: vi.fn(), uploader: {} } }));

import { ERASE_MAP } from "@/lib/eraseAccount";

// A person's data must never sit in a model nobody decided about: each model has
// an entry in ERASE_MAP, and so does each field that points at a User, holds an
// id without saying of what, or holds a picture (by its name). Every field of
// the User model itself has one: a new one may be personal whatever its name.

const MODELS_DIR = path.resolve(__dirname, "../models");
const REF_USER_TEXT = /ref:\s*(?:\(\s*\)\s*=>\s*)?(["'`])User\1/g;
/** By its name, a field that holds a picture or where to find one. */
const PICTURE_NAME = /url|publicid|image|photo|picture|avatar/i;
/** By its name, a field that holds an id. A schema's own "_id" is not one. */
const ID_NAME = /Ids?$/;

type AnyType = {
  instance?: string;
  options?: { ref?: unknown };
  schema?: Schema;
  caster?: AnyType;
  embeddedSchemaType?: AnyType;
  $embeddedSchemaType?: AnyType;
};

type Field = { name: string; pointsAtUser: boolean; needsDecision: boolean };

/** Every field of a schema, those of its subdocuments and arrays included. */
function fieldsOf(schema: Schema, prefix = ""): Field[] {
  const found: Field[] = [];
  schema.eachPath((name, raw) => {
    const type = raw as unknown as AnyType;
    const types = [type, type.caster, type.embeddedSchemaType, type.$embeddedSchemaType];
    const refs = types.map((t) => t?.options?.ref).filter((ref) => ref != null);
    // A function is asked what it names; a model names itself.
    const pointsAtUser = refs.some(
      (ref) => (typeof ref === "function" ? ((ref as { modelName?: string }).modelName ?? ref.call({})) : ref) === "User",
    );
    const last = name.split(".").at(-1)!;
    const idWithoutRef =
      last !== "_id" && refs.length === 0 && (ID_NAME.test(last) || types.some((t) => /^objectid$/i.test(t?.instance ?? "")));
    found.push({ name: prefix + name, pointsAtUser, needsDecision: pointsAtUser || idWithoutRef || PICTURE_NAME.test(last) });
    if (type.schema) found.push(...fieldsOf(type.schema, `${prefix}${name}.`));
  });
  return found;
}

const userPaths = (schema: Schema) => fieldsOf(schema).filter((f) => f.pointsAtUser).map((f) => f.name);

/** What the map does not answer for a model: the model itself, or a field of it. */
function undecided(model: string, schema: Schema, map: Record<string, Record<string, string>>): string[] {
  const rules = map[model];
  if (!rules) return [model];
  return fieldsOf(schema)
    .filter((f) => (model === "User" || f.needsDecision) && !rules[f.name])
    .map((f) => `${model}.${f.name}`);
}

const modelFiles = (dir: string) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((f) => f.split(path.sep).join("/"))
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .sort();

const files = modelFiles(MODELS_DIR);

const loaded = await Promise.all(
  files.map(async (file) => {
    const { default: model } = (await import(`../models/${file.replace(/\.ts$/, "")}.ts`)) as {
      default: mongoose.Model<unknown>;
    };
    return { file, name: model.modelName, schema: model.schema as unknown as Schema };
  }),
);

describe("ERASE_MAP: what an erasure does with every model", () => {
  it("finds a model in a subfolder", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "models-"));
    mkdirSync(path.join(dir, "deep", "er"), { recursive: true });
    for (const file of ["a.ts", "a.test.ts", "deep/er/b.ts"]) writeFileSync(path.join(dir, file), "");
    expect(modelFiles(dir)).toEqual(["a.ts", "deep/er/b.ts"]);
    rmSync(dir, { recursive: true });
  });

  it("asks for a decision about a picture, a reference given as a function and an id without ref", () => {
    const Receipt = new Schema({
      coverImageUrl: String,
      coverImagePublicId: String,
      owner: { type: Schema.Types.ObjectId, ref: () => "User" },
      approvedById: String,
      reviewer: Schema.Types.ObjectId,
      seenByIds: [String],
      title: String,
      billId: { type: Schema.Types.ObjectId, ref: "Bill" },
    });

    expect(undecided("Receipt", Receipt, { Receipt: {} })).toEqual([
      "Receipt.coverImageUrl",
      "Receipt.coverImagePublicId",
      "Receipt.owner",
      "Receipt.approvedById",
      "Receipt.reviewer",
      "Receipt.seenByIds",
    ]);
  });

  it("reads every file under models/", () => {
    expect(loaded.map((m) => m.file)).toEqual(files);
    expect(files).toContain("bill.ts");
  });

  it.each(loaded)("decides about $name ($file)", ({ name, schema }) => {
    expect(undecided(name, schema, ERASE_MAP)).toEqual([]);
  });

  // The walk above and the text of the file must agree, so a reference written
  // in a place the walk does not reach cannot pass unseen.
  it.each(loaded)("finds every User reference written in $file", ({ file, schema }) => {
    const written = readFileSync(path.join(MODELS_DIR, file), "utf8").match(REF_USER_TEXT) ?? [];
    expect(userPaths(schema)).toHaveLength(written.length);
  });

  it("asks for a decision about any new field of the User model, whatever its name", () => {
    const user = loaded.find((m) => m.name === "User")!.schema.clone();
    user.add({ nickname: String, address: { street: String } });
    expect(undecided("User", user, ERASE_MAP)).toEqual(["User.nickname", "User.address.street"]);
  });

  it("names no model or field that is gone", () => {
    expect(Object.keys(ERASE_MAP).sort()).toEqual(loaded.map((m) => m.name).sort());
    for (const { name, schema } of loaded) {
      const fields = fieldsOf(schema).map((f) => f.name);
      expect(Object.keys(ERASE_MAP[name]).filter((field) => !fields.includes(field)), name).toEqual([]);
    }
  });

  it("fails for a new model until it, and each of its User fields, is decided", () => {
    const person = { type: Schema.Types.ObjectId, ref: "User" };
    const Receipt = new Schema({
      ownerId: person,
      sharedWith: [person],
      notes: [new Schema({ by: person, text: String })],
      seen: { last: person },
      billId: { type: Schema.Types.ObjectId, ref: "Bill" },
    });

    expect(undecided("Receipt", Receipt, ERASE_MAP)).toEqual(["Receipt"]);
    expect(undecided("Receipt", Receipt, { Receipt: {} })).toEqual([
      "Receipt.ownerId",
      "Receipt.sharedWith",
      "Receipt.notes.by",
      "Receipt.seen.last",
    ]);
    const rules = { ownerId: "keep", sharedWith: "keep", "notes.by": "keep", "seen.last": "keep" };
    expect(undecided("Receipt", Receipt, { Receipt: rules })).toEqual([]);
  });
});
