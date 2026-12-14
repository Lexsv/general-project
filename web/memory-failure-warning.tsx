import { Chip } from '@mui/material';
import WarningAmber from '@mui/icons-material/WarningAmber';

/** Shared presentation for rejected memory writes in Chat and diagnostic reports. */
export function MemoryFailureBadge() {
  return <Chip size="small" color="warning" icon={<WarningAmber />} label="Suspected Hallucination" />;
}
