import type { ThreadPendingUserInput } from "@t3tools/client-runtime/state/thread-requests";
import { RuntimeRequestId } from "@t3tools/contracts";

export function makeUserInput(
  overrides: Omit<Partial<ThreadPendingUserInput>, "requestId"> & {
    readonly requestId?: string;
    readonly createdAt?: string;
  } = {},
): ThreadPendingUserInput {
  return {
    createdAt: "2026-12-21T12:00:00.000Z",
    responseCapability: "live",
    dismissible: true,
    questions: [
      {
        id: "q1",
        header: "Framework",
        question: "Which framework should we use?",
        options: [
          { label: "SolidJS", description: "Fine-grained reactivity", value: "solid" },
          { label: "React", description: "Virtual DOM", value: "react" },
        ],
        multiSelect: false,
      },
    ],
    ...overrides,
    requestId: RuntimeRequestId.make(overrides.requestId ?? "req-1"),
  };
}
