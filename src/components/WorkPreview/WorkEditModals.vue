<template>
    <ActorAssignModal
        v-model:show="actorEditor.show"
        :work-key="actorEditor.workKey"
        :work-title="actorEditor.title"
        :current-actors="work?.actors ?? []"
        @saved="emit('saved')"
    />
    <WorkMetaEditModal
        :show="metaEditor"
        :work="work"
        :from-path="fromPath"
        @update:show="(v) => emit('update:metaEditor', v)"
        @saved="emit('saved')"
    />
</template>

<script setup lang="ts">
import ActorAssignModal from '@/views/Actors/ActorAssignModal.vue';
import type { WorkDetailRow } from '@/views/Actors/libraryApi';
import WorkMetaEditModal from './WorkMetaEditModal.vue';

defineProps<{
    actorEditor: { show: boolean; workKey: string; title: string };
    metaEditor: boolean;
    work: WorkDetailRow | null;
    fromPath?: string;
}>();

const emit = defineEmits<{
    'update:metaEditor': [boolean];
    saved: [];
}>();
</script>
