import { describe, it, expect, vi, beforeEach } from "vitest";
import { groq } from "@/lib/anthropic";
import { extractProfile } from "@/lib/extraction";
import { assess } from "@/lib/assessment";

describe("CreditSense v2 fixes", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("2a: redacts applicant name from both extraction and assessment prompts", async () => {
    const capturedPrompts: string[] = [];
    const createMock = vi.spyOn(groq.chat.completions, "create").mockImplementation(
      (async (params: { messages: { role: string; content: string }[]; stream?: boolean }) => {
        for (const m of params.messages) {
          capturedPrompts.push(m.content);
        }
        if (params.stream) {
          return {
            async *[Symbol.asyncIterator]() {
              yield {
                choices: [
                  {
                    delta: {
                      content: "Assessed [POL-FOIR-001].",
                      tool_calls: [
                        {
                          id: "tc_1",
                          function: {
                            arguments: JSON.stringify({
                              recommendation: "APPROVE",
                              confidence: 90,
                              findings: [
                                {
                                  label: "FOIR",
                                  severity: "low",
                                  detail: "Within limit",
                                  policyRef: "POL-FOIR-001",
                                },
                              ],
                            }),
                          },
                        },
                      ],
                    },
                  },
                ],
              };
            },
          };
        }
        return {
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    type: "function",
                    function: {
                      arguments: JSON.stringify({
                        monthlyIncome: 85000,
                        monthlyObligations: 15000,
                        averageBankBalance: 90000,
                        bouncedPayments: 0,
                        employmentType: "SALARIED",
                        creditScore: 760,
                        notes: "Clean",
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }) as unknown as typeof groq.chat.completions.create
    );

    const extracted = await extractProfile(
      [
        {
          type: "PAYSLIP",
          fileName: "slip.txt",
          rawText: "Employee Name: Aarav Sharma\nNet Salary: INR 85,000",
        },
      ],
      "Aarav Sharma"
    );

    await assess(
      {
        applicantName: "Aarav Sharma",
        amountRequested: 400000,
        tenureMonths: 36,
        purpose: "Home renovation",
      },
      extracted,
      () => {},
      [
        {
          id: "chunk-foir",
          title: "[POL-FOIR-001] FOIR ceiling",
          content: "Max FOIR 50%",
          distance: 0.1,
        },
      ]
    );

    expect(createMock).toHaveBeenCalledTimes(2);
    const allText = capturedPrompts.join("\n");
    expect(allText).not.toMatch(/Aarav Sharma/i);
    expect(allText).toContain("[Applicant]");
  });
});
