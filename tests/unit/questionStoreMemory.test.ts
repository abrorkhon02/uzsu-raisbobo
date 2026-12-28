import { describeQuestionStore } from '../helpers/questionStoreSpec';
import { MemoryStore } from '../helpers/memoryStore';

describeQuestionStore(() => Promise.resolve(new MemoryStore().questions));
