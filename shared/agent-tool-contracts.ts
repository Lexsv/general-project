export type AgentExecutionStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "incomplete";

export interface BaseMessage {
  id: string;
  conversationId: string;
  runId: string;
  createdAt: number;
  role: "user" | "assistant" | "system";
}

export interface TextMessage extends BaseMessage {
  rag?: import("../web/knowledge-history-details").HistoryRecord;
  blocked?: true;
  type: "text";
  text: string;
}

export interface Conversation {
  fullContext?: boolean;
  slidingSelected?: boolean;
  stickySelected?: boolean;
  memorySelected?: boolean;
  requestTokenLimit?: number;
  contextStrategy?: 'token-budget' | 'key-facts';
  recentMessages?: number;
  id: string;
  title?: string;
  messageIds: string[];
  runIds: string[];
  startedAt: number;
}

export interface AgentRun {
  id: string;
  conversationId: string;
  agentId: string;
  status: AgentExecutionStatus;
  startedAt: number;
  endedAt?: number;
  messageIds: string[];
  toolExecutionIds: string[];
}

export interface ToolExecution {
  id: string;
  runId: string;
  toolCallId?: string;
  toolId: string;
  status: AgentExecutionStatus | "skipped" | "unknown";
  arguments: unknown;
  output?: unknown;
  error?: string;
  startedAt: number;
  endedAt?: number;
}
