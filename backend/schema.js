import { z } from "zod";
import { questionIds } from "./catalog.js";

const text = (max) => z.string().trim().min(1).max(max);
export const demandSchema = z.object({
  title: text(160),
  manager: text(120),
  department: text(100),
  description: text(12000),
  priority: z.enum(["Low", "Medium", "High", "Critical"]),
  answers: z.partialRecord(z.enum(questionIds), z.string().trim().max(6000))
}).strict();

export const decisionSchema = z.object({
  decision: z.enum(["approve", "reject"]),
  approver: text(120),
  comments: text(4000)
}).strict();

export const expertSchema = z.object({
  questions: z.array(z.object({
    id: z.string(),
    score: z.number().int().min(0).max(10),
    evidence: z.string().max(2000),
    rationale: text(3000),
    recommendation: text(3000)
  }).strict()).length(10),
  summary: text(4000)
}).strict();
