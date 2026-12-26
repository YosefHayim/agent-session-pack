interface SizeBoundSession {
  readonly modifiedAt: Date;
  readonly sizeBytes: number;
}

// When every session is over the size limit, the smallest one is returned so it can be reported.
export function selectNewestSessionWithinSize<Session extends SizeBoundSession>(
  sessions: ReadonlyArray<Session>,
  maxSizeBytes: number,
): Session | undefined {
  const sessionsWithinMaxSize = sessions.filter(function isWithinMaxSize(session) {
    return session.sizeBytes <= maxSizeBytes;
  });

  if (sessionsWithinMaxSize.length == 0) {
    return selectSmallestSession(sessions);
  }

  return selectNewestSession(sessionsWithinMaxSize);
}

function selectNewestSession<Session extends SizeBoundSession>(
  sessions: ReadonlyArray<Session>,
): Session | undefined {
  let newestSession = sessions[0];

  for (const session of sessions) {
    if (newestSession == null || session.modifiedAt > newestSession.modifiedAt) {
      newestSession = session;
    }
  }

  return newestSession;
}

function selectSmallestSession<Session extends SizeBoundSession>(
  sessions: ReadonlyArray<Session>,
): Session | undefined {
  let smallestSession = sessions[0];

  for (const session of sessions) {
    if (smallestSession == null || session.sizeBytes < smallestSession.sizeBytes) {
      smallestSession = session;
    }
  }

  return smallestSession;
}
