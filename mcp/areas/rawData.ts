// Rådata: the whole saved data as it is stored (the escape hatch).

import { getData } from '../client';
import { jsonResult } from '../util';
import { view, type Area } from './types';

export const rawDataArea: Area = {
  name: 'Rådata',
  tools: [
    {
      kind: 'read',
      name: 'get_raw_data',
      title: 'Raw finance data',
      about: 'The whole saved data as it is stored (ExportPayload), with no figures worked out. The escape hatch: each area\'s get_* tool gives the same records with their ids and the computed figures, so use this only for what they do not cover.',
      purpose: 'all stored data, the escape hatch',
      views: [
        view({
          name: 'raw_data',
          line: 'every stored field (profile, aiContext, accountLabels, rules, snapshots and the rest), as the app saves it.',
          args: {},
          run: async () => jsonResult((await getData()).blob),
          example: {},
        }),
      ],
      hints: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
  ],
};
