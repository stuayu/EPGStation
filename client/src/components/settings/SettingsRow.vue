<template>
    <div class="settings-row">
        <div class="settings-row-copy">
            <div class="text-body-1">{{ title }}</div>
            <div v-if="description" class="text-body-2 text-medium-emphasis">{{ description }}</div>
        </div>
        <div class="settings-row-control">
            <slot :label="title" />
        </div>
    </div>
</template>

<script setup lang="ts">
defineProps<{ title: string; description?: string }>();
</script>

<style lang="sass" scoped>
.settings-row
    display: flex
    align-items: center
    justify-content: space-between
    gap: 12px
    min-height: 48px
    padding-block: 4px

.settings-row-copy
    min-width: 0
    overflow-wrap: anywhere

.settings-row-control
    flex: none
    max-width: 48%
</style>
