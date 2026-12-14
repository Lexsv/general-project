import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SessionChat } from './knowledge-chat-workspace';
import { createManagerConversation } from '../shared/manager-agent';
import { createBuiltInToolRegistry } from '../shared/tool-runtime';
import { ProviderRegistry } from '../shared/provider-registry';

it('renders the conversation history and stats without the retired strategy selector',()=>{
  const conversation=createManagerConversation();conversation.conversation.fullContext=true;
  const html=renderToStaticMarkup(<SessionChat initialConversation={conversation} title="Profile conversation" toolRegistry={createBuiltInToolRegistry()} registry={new ProviderRegistry()} openAIModel="gpt-5.6-terra" />);
  expect(html).toContain('Conversation history');
  expect(html).toContain('Session stats');
  expect(html).not.toContain('aria-label="Context strategy"');
});

it('places the compact MCP trigger immediately before Settings in durable chat',()=>{
  const props={initialConversation:createManagerConversation(),title:"Session placement fixture",toolRegistry:createBuiltInToolRegistry(),
    registry:new ProviderRegistry(),openAIModel:"gpt-5.6-terra"};
  expect(renderToStaticMarkup(<SessionChat {...props} active={false}/>)).not.toContain('Add Tools');
  const html=renderToStaticMarkup(<SessionChat {...props}/>);
  const title=html.indexOf(">Session placement fixture<"), tools=html.indexOf('aria-label="Add Tools"');
  const settings=html.indexOf('aria-label="Open chat settings"');
  expect(title).toBeGreaterThan(-1);
  expect(tools).toBeGreaterThan(title);
  expect(settings).toBeGreaterThan(tools);
  expect(html.slice(tools, settings)).toContain("AddIcon");
  expect(html).not.toContain(">Add Tools</button>");
});
