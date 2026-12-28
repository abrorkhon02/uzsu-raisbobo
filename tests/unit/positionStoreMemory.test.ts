import { describePositionStore } from '../helpers/positionStoreSpec';
import { MemoryStore } from '../helpers/memoryStore';

describePositionStore(() => Promise.resolve(new MemoryStore().positions));
