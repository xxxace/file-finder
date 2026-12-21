<template>
    <div class="scrape-workbench">
        <ScrapeHistoryRail
            ref="railRef"
            :collapsed="wb.railCollapsed.value"
            :active-job-id="wb.activeJobId.value"
            :live-snap="wb.liveSnap.value"
            :interrupted-jobs="wb.interruptedJobs.value"
            :history-jobs="wb.historyJobs.value"
            :disks="wb.disks.value"
            :deleting="wb.deletingJobs.value"
            @select="(id) => wb.selectJob(id)"
            @delete-jobs="(ids) => wb.deleteJobs(ids, () => railRef?.exitManage())"
        />

        <div class="scrape-main">
            <Transition name="scrape-pane" mode="out-in">
            <ScrapePickPane
                v-if="wb.activeJobId.value === ''"
                v-model:pick-source="wb.pickSource.value"
                v-model:selected-serial="wb.selectedSerial.value"
                v-model:scope-filter="wb.scopeFilter.value"
                v-model:include-partial="wb.includePartial.value"
                v-model:skip-tombstones="wb.skipTombstones.value"
                v-model:force-rescrape="wb.forceRescrape.value"
                v-model:manual-text="wb.manualText.value"
                :disks="wb.disks.value"
                :disks-loading="wb.disksLoading.value"
                :candidates="wb.candidates.value"
                :selected-keys="wb.selectedKeys.value"
                :scanning="wb.scanning.value"
                :scan-error="wb.scanError.value"
                :acting="wb.acting.value"
                :is-busy="wb.isLiveRunningOrPaused.value"
                :interrupted-jobs="wb.interruptedJobs.value"
                :stats="wb.pickStats.value"
                @scan="wb.scanCandidates()"
                @start="wb.startNewJob()"
                @toggle="wb.toggleCandidate"
                @select-all="wb.selectAllCandidates"
                @force-tombstone="wb.forceIncludeTombstone"
                @open-work="(wk) => emit('open-work', wk, null)"
                @resume-interrupted="wb.resumeInterrupted"
                @ignore-interrupted="wb.ignoreInterrupted"
                @inspect-job="(id) => wb.selectJob(id)"
                @go-files="emit('go-files')"
            />

            <ScrapeJobPane
                v-else
                v-model:row-filter="wb.rowFilter.value"
                v-model:row-query="wb.rowQuery.value"
                :snap="wb.viewingSnap.value"
                :viewing-is-live="wb.viewingIsLive.value"
                :is-interrupted="isViewingInterrupted"
                :items-loading="wb.itemsLoading.value"
                :is-busy-any="wb.isLiveRunningOrPaused.value"
                :is-busy-other="wb.isLiveRunningOrPaused.value && !wb.viewingIsLive.value"
                :acting="wb.acting.value"
                :pace-banner="wb.paceBanner.value"
                :now-ms="wb.nowMs.value"
                :rows="wb.displayRows.value"
                :filtered-rows="wb.filteredRows.value"
                :summary="wb.summary.value"
                :inspector-open="wb.inspectorOpen.value"
                :inspector-tab="wb.inspectorTab.value"
                :selected-work-key="wb.selectedWorkKey.value"
                @pause="wb.pauseLiveJob()"
                @resume="wb.resumeLiveJob()"
                @stop="wb.stopLiveJob()"
                @resume-interrupted="wb.resumeInterrupted(wb.activeJobId.value)"
                @retry-failed="wb.retryTargets(wb.summary.value.failedTargets)"
                @retry-blocked="wb.retryTargets(wb.summary.value.blockedTargets)"
                @view-works="emit('view-works')"
                @toggle-inspector="wb.toggleInspectorTab"
                @inspect-row="(r) => wb.openInspectorRow(r)"
                @open-work="(r) => emit('open-work', r.workKey, r.row?.coverUrl ?? null, r.writeRel || r.workKey)"
                @rescrape-row="(r) => wb.retryTargets([r.target])"
            />
            </Transition>
        </div>

        <ScrapeInspector
            v-if="wb.activeJobId.value !== ''"
            v-model:tab="wb.inspectorTab.value"
            v-model:events-scope="wb.eventsScope.value"
            v-model:events-level="wb.eventsLevel.value"
            :open="wb.inspectorOpen.value"
            :work-key="wb.selectedWorkKey.value"
            :selected-row="wb.selectedRow.value"
            :archive="wb.archiveRecord.value"
            :library-detail="wb.libraryDetail.value"
            :loading="wb.compareLoading.value"
            :is-busy="wb.isLiveRunningOrPaused.value"
            :events="wb.filteredEvents.value"
            :events-loading="wb.eventsLoading.value"
            @close="wb.inspectorOpen.value = false"
            @open-work="(wk) => emit('open-work', wk, wb.selectedRow.value?.row?.coverUrl ?? null, wb.selectedRow.value?.writeRel || wk)"
            @open-actor="(id) => emit('open-actor', id)"
            @rescrape="wb.selectedRow.value && wb.retryTargets([wb.selectedRow.value.target])"
        />
    </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import type { useScrapeWorkbench } from './useScrapeWorkbench';
import ScrapeHistoryRail from './ScrapeHistoryRail.vue';
import ScrapeInspector from './ScrapeInspector.vue';
import ScrapeJobPane from './ScrapeJobPane.vue';
import ScrapePickPane from './ScrapePickPane.vue';

const props = defineProps<{
    workbench: ReturnType<typeof useScrapeWorkbench>;
}>();

const emit = defineEmits<{
    'open-work': [workKey: string, coverUrl: string | null, itemKey?: string];
    'open-actor': [actorId: string];
    'view-works': [];
    'go-files': [];
}>();

const wb = props.workbench;
const railRef = ref<InstanceType<typeof ScrapeHistoryRail> | null>(null);

const isViewingInterrupted = computed(() =>
    wb.interruptedJobs.value.some((j) => j.jobId === wb.activeJobId.value),
);
</script>

<style lang="less" scoped src="./scrape.less"></style>
