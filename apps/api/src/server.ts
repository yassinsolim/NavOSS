import { z } from 'zod/v4';

import { buildApp } from './app.js';
import { createCalgaryRoadEventProvider } from './calgary-road-event-provider.js';
import { createDriveBcRoadEventProvider } from './drivebc-road-event-provider.js';
import { createDriveBcTrafficCameraProvider } from './drivebc-traffic-camera-provider.js';
import {
  createDefaultProvincialRoadEventFeeds,
  createProvincialRoadEventService,
  roadEventKeysFromEnvironment,
} from './provincial-road-events.js';

const ServerEnvironmentSchema = z
  .object({
    HOST: z.string().min(1).default('127.0.0.1'),
    PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  })
  .strict();

const environment = ServerEnvironmentSchema.parse({
  HOST: process.env.HOST,
  PORT: process.env.PORT,
});
const eventProvider = createCalgaryRoadEventProvider({
  onFailure: (failure) => {
    app.log.warn(failure, 'Calgary road-event feed failed validation or loading');
  },
});
const driveBcEventProvider = createDriveBcRoadEventProvider();
const driveBcTrafficCameraProvider = createDriveBcTrafficCameraProvider();
const provincialRoadEvents = createProvincialRoadEventService(
  createDefaultProvincialRoadEventFeeds(roadEventKeysFromEnvironment(), {
    onFailure: (failure) => {
      app.log.warn(failure, 'Official road-event feed failed validation or loading');
    },
  }),
);
const app = await buildApp({
  driveBcEventProvider,
  driveBcTrafficCameraProvider,
  eventProvider,
  logger: true,
  provincialRoadEvents,
});

// Node is process 1 in the container, where a signal without a handler does nothing: Docker would
// wait, then kill the API in the middle of its requests. Closing lets them finish first.
const stop = (): void => {
  // Closing drops only the connections that are idle now. The proxy keeps the others open after
  // their last answer, which would hold the process up until Docker kills it.
  setInterval(() => {
    app.server.closeIdleConnections();
  }, 100);
  app.close().then(
    () => process.exit(),
    (error: unknown) => {
      app.log.error(error);
      process.exit(1);
    },
  );
};
process.once('SIGTERM', stop);
process.once('SIGINT', stop);

try {
  await app.listen({ host: environment.HOST, port: environment.PORT });
  driveBcEventProvider.start?.();
  driveBcTrafficCameraProvider.start?.();
  eventProvider.start?.();
  provincialRoadEvents.start();
} catch (error: unknown) {
  app.log.error(error);
  process.exitCode = 1;
}
