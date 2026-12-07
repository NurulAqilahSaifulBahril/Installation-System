import { NextResponse } from 'next/server';
import { AuthError, requireUser } from '@/lib/auth';
import { runScheduleSync } from '@/lib/schedule-sync';
import { readOpsState } from '@/lib/ops-store';

export const dynamic = 'force-dynamic';

export async function POST() {
  try {
    await requireUser();
  } catch (error) {
    const status = error instanceof AuthError ? error.status : 401;
    return NextResponse.json(
      {
        success: false,
        error:
          status === 403
            ? 'Not allowed to sync schedule.'
            : 'Not signed in.',
      },
      { status },
    );
  }
  try {
    const { result, stdout, stderr } = await runScheduleSync();
    console.log('[Schedule Sync API] Output:', stdout.slice(-2000));
    if (stderr) console.warn('[Schedule Sync API] Stderr:', stderr);

    return NextResponse.json({
      success: true,
      message: 'Schedule synchronized successfully with latest Google Sheet data',
      result: result || {
        lastSynced: new Date().toISOString(),
      },
      stdout: stdout.slice(-1000),
    });
  } catch (error: any) {
    console.error('[Schedule Sync API] Error:', error);
    return NextResponse.json(
      {
        success: false,
        error: error?.message || 'Failed to synchronize schedule',
        stderr: error?.stderr,
      },
      { status: 500 },
    );
  }
}

export async function GET() {
  try {
    const { state } = await readOpsState();
    return NextResponse.json({
      success: true,
      lastScheduleSync: (state as any)?.lastScheduleSync || null,
      groupsCount: state.groups?.length || 0,
      draftPlacementsCount: (state.scheduleDraft as any)?.placements?.length || 0,
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message },
      { status: 500 },
    );
  }
}
