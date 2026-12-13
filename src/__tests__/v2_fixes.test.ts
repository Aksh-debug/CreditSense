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

  it("2b: retries extraction once on Zod validation failure and succeeds on valid retry", async () => {
    const createMock = vi
      .spyOn(groq.chat.completions, "create")
      .mockResolvedValueOnce({
        choices: [
          {
            message: {
              tool_calls: [
                {
                  type: "function",
                  function: {
                    arguments: JSON.stringify({
                      monthlyIncome: -5000,
                      creditScore: 1200,
                      notes: "bad",
                    }),
                  },
                },
              ],
            },
          },
        ],
      } as never)
      .mockResolvedValueOnce({
        choices: [
          {
            message: {
              tool_calls: [
                {
                  type: "function",
                  function: {
                    arguments: JSON.stringify({
                      monthlyIncome: 50000,
                      creditScore: 750,
                      notes: "fixed",
                    }),
                  },
                },
              ],
            },
          },
        ],
      } as never);

    const res = await extractProfile([
      { type: "PAYSLIP", fileName: "p.txt", rawText: "Salary 50000, CIBIL 750" },
    ]);
    expect(createMock).toHaveBeenCalledTimes(2);
    expect(res.monthlyIncome).toBe(50000);
    expect(res.creditScore).toBe(750);
  });

  it("2b: throws error if extraction fails Zod validation twice", async () => {
    vi.spyOn(groq.chat.completions, "create").mockResolvedValue({
      choices: [
        {
          message: {
            tool_calls: [
              {
                type: "function",
                function: {
                  arguments: JSON.stringify({
                    monthlyIncome: -100,
                    creditScore: 100,
                    notes: "still bad",
                  }),
                },
              },
            ],
          },
        },
      ],
    } as never);

    await expect(
      extractProfile([{ type: "PAYSLIP", fileName: "p.txt", rawText: "Salary" }])
    ).rejects.toThrow(/Extraction validation failed after retry/);
  });

  it("2c: filters citedPolicyIds to only referenced clauses and returns [] when none match", async () => {
    const chunks = [
      { id: "c-foir", title: "[POL-FOIR-001] FOIR ceiling", content: "Max 50%", distance: 0.1 },
      { id: "c-bur", title: "[POL-BUR-001] Bureau score", content: "Min 700", distance: 0.2 },
    ];
    const profile = {
      monthlyIncome: 85000,
      monthlyObligations: 15000,
      averageBankBalance: 90000,
      bouncedPayments: 0,
      employmentType: "SALARIED" as const,
      creditScore: 760,
      notes: "",
    };
    const app = {
      applicantName: "Test User",
      amountRequested: 400000,
      tenureMonths: 36,
      purpose: "Medical",
    };

    // Case 1: Only POL-FOIR-001 referenced
    vi.spyOn(groq.chat.completions, "create").mockResolvedValueOnce({
      async *[Symbol.asyncIterator]() {
        yield {
          choices: [
            {
              delta: {
                content: "Checked POL-FOIR-001.",
                tool_calls: [
                  {
                    id: "tc_1",
                    function: {
                      arguments: JSON.stringify({
                        recommendation: "APPROVE",
                        confidence: 88,
                        findings: [
                          {
                            label: "FOIR",
                            severity: "low",
                            detail: "Passes POL-FOIR-001",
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
    } as never);

    const res1 = await assess(app, profile, () => {}, chunks);
    expect(res1.citedPolicyIds).toEqual(["c-foir"]);

    // Case 2: None referenced -> empty list []
    vi.spyOn(groq.chat.completions, "create").mockResolvedValueOnce({
      async *[Symbol.asyncIterator]() {
        yield {
          choices: [
            {
              delta: {
                content: "Looks good overall.",
                tool_calls: [
                  {
                    id: "tc_2",
                    function: {
                      arguments: JSON.stringify({
                        recommendation: "APPROVE",
                        confidence: 80,
                        findings: [
                          { label: "General", severity: "low", detail: "OK", policyRef: null },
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
    } as never);

    const res2 = await assess(app, profile, () => {}, chunks);
    expect(res2.citedPolicyIds).toEqual([]);
  });
});
