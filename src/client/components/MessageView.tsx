import { isToolUIPart, type UIMessage } from "ai";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ToolCall } from "./ToolCall";

interface Props {
	message: UIMessage;
	onApproval: (id: string, approved: boolean) => void;
}

export function MessageView({ message, onApproval }: Props) {
	return (
		<div className={`msg msg-${message.role}`}>
			{message.parts.map((part, i) => {
				const key = `${message.id}-${i}`;
				if (part.type === "text") {
					return message.role === "user" ? (
						<p key={key} className="user-text">
							{part.text}
						</p>
					) : (
						<div key={key} className="markdown">
							{/* react-markdown escapes raw HTML by default, so model output cannot inject markup */}
							<Markdown remarkPlugins={[remarkGfm]}>{part.text}</Markdown>
						</div>
					);
				}
				if (isToolUIPart(part)) return <ToolCall key={key} part={part} onApproval={onApproval} />;
				return null;
			})}
		</div>
	);
}
