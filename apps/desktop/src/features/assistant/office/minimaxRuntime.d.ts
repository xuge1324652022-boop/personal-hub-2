// Narrow host contract for the vendored MiniMax Code / Pi runtime.
import type { AiChatMessage } from '../aiChatService';
import type { dispatchOfficeToolCall } from './officeTools';
type Details = Awaited<ReturnType<typeof dispatchOfficeToolCall>>;
type ToolResult = { content: {type:'text';text:string}[]; details?: Details };
type Reply = {
  role: 'assistant'; timestamp: number; wire: AiChatMessage;
  stopReason: 'stop' | 'toolUse' | 'error' | 'aborted';
  content: ({type:'text'; text:string} | {type:'toolCall'; name:string; id:string; arguments:unknown})[];
};
type ResultMessage = ToolResult & {role:'toolResult';toolCallId:string; toolName:string; isError:boolean};
type Message = Reply | ResultMessage | {role:'user';wire:AiChatMessage};
type Stream = AsyncIterable<unknown> & {result():Promise<Reply>};
export function createAssistantMessageEventStream(): Stream & {
  push(e:{type:'done';message:Reply} | {type:'error';error:Reply}):void;
};
export function withLLMStreamCleanup(stream:Stream,owner:{signal:AbortSignal;close():void}):Stream;
export class LLMReplyLoopGuard {
  feed(event:{type:'text_delta'|'thinking_delta';delta:string}):unknown;
}
export function runAgentLoop(
  prompts:Message[],
  context:{messages:Message[];tools:{name:string;description:string;parameters:Record<string,unknown>;
    executionMode:'sequential'|'parallel'; execute(id:string,args:unknown):Promise<ToolResult>}[]},
  config:{model:{id:string};convertToLlm(messages:Message[]):AiChatMessage[];
    shouldStopAfterTurn():boolean},
  emit:(event:{type:'turn_end';toolResults:ResultMessage[]} | {type:'agent_start'|'turn_start'|'message_start'|'message_end'|'agent_end'|'tool_execution_start'|'tool_execution_end'})=>void,
  signal:AbortSignal|undefined,
  stream:(model:unknown,context:{messages:AiChatMessage[]})=>Stream,
):Promise<Message[]>;
