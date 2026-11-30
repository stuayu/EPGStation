<template>
    <section class="settings-section" :class="{ 'settings-section--caution': caution }" :aria-labelledby="headingId">
        <h2 :id="headingId" class="settings-section-heading">{{ title }}</h2>
        <slot />
    </section>
</template>

<script setup lang="ts">
import { useId } from 'vue';

defineProps<{ title: string; caution?: boolean }>();
const headingId = useId();
</script>

<style lang="sass" scoped>
.settings-section
    display: flow-root
    min-width: 0
    padding: 16px
    background: rgb(var(--v-theme-surface))
    border: 1px solid rgba(var(--v-border-color), var(--v-border-opacity))
    border-radius: 12px

.settings-section + .settings-section
    margin-block-start: 16px

.settings-section--caution
    border-inline-start: 4px solid rgb(var(--v-theme-warning))

.settings-section-heading
    margin-block-end: 12px
    font-size: 1.125rem
    font-weight: 600
    overflow-wrap: anywhere

@media (max-width: 599px)
    .settings-section
        padding: 12px
</style>
