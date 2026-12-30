<template>
    <template v-for="(segment, index) in splitArib(text)" :key="index">
        <span v-if="segment.badge !== null" :class="segment.badge">{{ segment.text }}</span>
        <template v-else>{{ segment.text }}</template>
    </template>
</template>
<script setup lang="ts">
import { splitArib } from '@/util/aribGaiji';

defineProps<{ text: string }>();
</script>
