// Leads as a list or a board (RAD-220): the two views of one set of records, side by side in the control panel.
import { ViewSwitch as Switch } from '../../../components/ui/record/board.tsx';

export const ViewSwitch = ({ on }: { on: 'list' | 'board' }) => <Switch on={on} list="/crm/leads" board="/crm/board" />;
