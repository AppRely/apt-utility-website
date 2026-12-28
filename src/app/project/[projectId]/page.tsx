'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { MainFrames } from '@/components/dashboard/MainFrames';

export default function ProjectPage() {
  const params = useParams<{ projectId: string }>();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const projectId = Number(params.projectId);
    if (!Number.isSafeInteger(projectId) || projectId <= 0) return;
    sessionStorage.setItem('projectId', String(projectId));
    setReady(true);
  }, [params.projectId]);

  return ready ? <MainFrames /> : null;
}
