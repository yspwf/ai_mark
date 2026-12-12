import { Command } from "@langchain/langgraph";
import {
  HumanMessage,
  type BaseMessage,
} from "@langchain/core/messages";

import { graph } from "./graph";

export type TurnInterrupt = {
  question: string;
  missingFields?: string[];
};

export type TurnResult = {
  replies: string[];
  interrupts: TurnInterrupt[];
};

function readMessages(values: unknown): BaseMessage[] {
  if (
    !values ||
    typeof values !== "object" ||
    !("messages" in values) ||
    !Array.isArray(values.messages)
  ) {
    return [];
  }

  return values.messages as BaseMessage[];
}

function parseInterrupt(value: unknown): TurnInterrupt {
  if (!value || typeof value !== "object" || !("question" in value)) {
    throw new Error("无法识别图返回的 interrupt 格式");
  }

  if (typeof value.question !== "string") {
    throw new Error("interrupt.question 必须是字符串");
  }

  const missingFields =
    "missingFields" in value &&
    Array.isArray(value.missingFields) &&
    value.missingFields.every((item) => typeof item === "string")
      ? value.missingFields
      : undefined;

  return {
    question: value.question,
    missingFields,
  };
}

export async function invokeTurn(
  threadId: string,
  userInput: string
): Promise<TurnResult> {
  const config = {
    configurable: {
      thread_id: threadId,
    },
  };

  const before = await graph.getState(config);

  const pendingBefore = (before.tasks ?? []).flatMap(
    (task) => task.interrupts ?? []
  );

  const interrupted = pendingBefore.length > 0;

  if (!interrupted && (before.next?.length ?? 0) > 0) {
    throw new Error(
      "当前会话存在未完成的图任务，但没有可恢复的用户中断；请先处理上一次执行异常。"
    );
  }

  const beforeMessages = readMessages(before.values);

  await graph.invoke(
    interrupted
      ? new Command({ resume: userInput })
      : { messages: [new HumanMessage(userInput)] },
    config
  );

  const after = await graph.getState(config);
  const afterMessages = readMessages(after.values);

  const newMessages = afterMessages.slice(beforeMessages.length);

  const replies = newMessages
    .filter((message) => message.getType() === "ai")
    .map((message) =>
      typeof message.content === "string"
        ? message.content
        : JSON.stringify(message.content)
    );

  const interrupts = (after.tasks ?? [])
    .flatMap((task) => task.interrupts ?? [])
    .map((item) => parseInterrupt(item.value));

  return {
    replies,
    interrupts,
  };
}