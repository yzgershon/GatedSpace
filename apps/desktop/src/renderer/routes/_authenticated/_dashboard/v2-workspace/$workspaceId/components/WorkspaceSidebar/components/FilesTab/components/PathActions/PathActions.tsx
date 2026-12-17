import { PathActionsMenuItems } from "../../../PathActionsMenuItems";

interface PathActionsProps {
	absolutePath: string;
	relativePath: string;
}

export function PathActions(props: PathActionsProps) {
	return <PathActionsMenuItems {...props} menuType="dropdown" />;
}
