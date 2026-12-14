import type { DatabaseSync } from 'node:sqlite';
import type { TopicRepository } from '../shared/topic-persistence';
import type { TopicSegmentRepository } from '../shared/topic-lifecycle';
import type { TopicCandidate } from '../shared/topic-memory';
import type { SemanticRecommendation } from '../shared/semantic-assessor';
import type { SemanticAssessment } from '../shared/topic-semantic';
import type { HistoryEvent } from '../shared/conversation-history';
import type { TopicCatalogEntry } from '../shared/topic-lifecycle';
export type ControlledTopicProposal={candidate:TopicCandidate;recommendation:SemanticRecommendation;assessment?:SemanticAssessment;expectedTopicRevision:number};
export type ControlledSegmentRequest={authorized:true;analysisComplete:true;candidateCount:number;segmentId:string;sourceRevision:string;catalogRevision:string;proposals:ControlledTopicProposal[]};
export interface ControlledTopicRepository {
  controlledSnapshot(sessionId:string,runId:string):{segmentId:string;sourceRevision:string;catalogRevision:string;completed:boolean;events:HistoryEvent[];topics:TopicCatalogEntry[]};
  commitControlledSegment(sessionId:string,runId:string,request:ControlledSegmentRequest):{completed:boolean;alreadyCompleted:boolean};
}
export function createTopicRepository(db:DatabaseSync):TopicRepository & TopicSegmentRepository & ControlledTopicRepository;
