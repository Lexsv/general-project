import { startCollector } from "../backend/monitoring-collector.mjs";
import { appConfig } from "../shared/app-config.ts";
import { join, resolve } from 'node:path';
import { createSessionServer } from '../backend/sessions.mjs';
import { FileCredentialStore } from '../backend/file-credential-store.mjs';
import { createInstructionDetectorStartup } from '../backend/instruction-detector-startup.ts';
import { schedulerLogger } from '../backend/scheduler-log.mjs';

const directory = resolve('data');
const detector = createInstructionDetectorStartup(
  process.env.DAY18_INSTRUCTION_DETECTOR_PROVIDER || undefined,
  process.env.DAY18_INSTRUCTION_DETECTOR_MODEL || undefined,
);
const enabled = process.env.MONITORING_PROMETHEUS === "1";
const monitoringDirectory = process.env.GRAFANA_EXPORT === "1" ? "/app/monitoring" : undefined;
const backend = createSessionServer(join(directory, 'sessions.sqlite'), {
  monitoringDirectory,
  monitoring: { enabled, windowSeconds: Number(process.env.MONITORING_WINDOW_SECONDS), grafanaOrigin: process.env.MONITORING_GRAFANA_ORIGIN },
  credentialStore: new FileCredentialStore(join(directory, 'credentials')),
  instructionDetector: detector.config,
  instructionDetectorEnabled: detector.isEnabled,
  schedulerOptions: { log: schedulerLogger(join(directory, 'logs')) },
});
if (enabled) startCollector(backend, monitoringDirectory);
backend.listen(3018, '127.0.0.1', () => console.log(`${appConfig.displayTitle} API listening on port 3018.`));
process.on('SIGUSR2', () => detector.disable());
for (const signal of ['SIGTERM', 'SIGINT'])
  process.once(signal, () => { void backend.stopExecutions(); backend.close(); });
