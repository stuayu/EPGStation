<template>
    <div class="pt" :class="{ 'has-side': side.length > 0 && main.length > 0 }">
        <div v-for="(column, columnIndex) in [main, side]" :key="columnIndex" class="pt-column">
            <section v-for="(section, sectionIndex) in column" :key="sectionIndex">
                <h4 v-if="section.title !== ''">{{ section.title }}</h4>
                <p v-for="(line, lineIndex) in section.paragraphs" :key="lineIndex">
                    <template v-for="(part, partIndex) in splitLinks(line)" :key="partIndex">
                        <a v-if="part.href !== null" :href="part.href" target="_blank" rel="noopener noreferrer">{{ part.text }}</a>
                        <template v-else>{{ part.text }}</template>
                    </template>
                </p>
                <template v-for="(group, groupIndex) in section.groups" :key="groupIndex">
                    <div v-if="section.kind === 'cast'" class="pt-cast">
                        <span v-if="group.label !== ''" class="pt-label">{{ group.label }}</span>
                        <span v-for="(name, nameIndex) in group.names" :key="nameIndex" class="pt-chip">{{ name }}</span>
                    </div>
                    <div v-else class="pt-staff">
                        <span class="pt-label">{{ group.label }}</span>
                        <span>{{ group.names.join('、') }}</span>
                    </div>
                </template>
            </section>
        </div>
    </div>
</template>
<script setup lang="ts">
import { computed } from 'vue';
import { parseProgramText, splitLinks } from '@/util/programText';

const props = defineProps<{ text: string }>();
const sections = computed(() => parseProgramText(props.text));
// 本文は左、出演者とスタッフは右。幅が狭いときは順に積む。
const main = computed(() => sections.value.filter(section => section.kind === 'text'));
const side = computed(() => sections.value.filter(section => section.kind !== 'text'));
</script>
<style lang="sass" scoped>
.pt
    display: grid
    gap: 0 32px
    line-height: 1.8
h4
    font-size: .8rem
    color: rgb(var(--v-theme-primary))
    border-bottom: 1px solid rgba(var(--v-theme-primary), .4)
    margin: 12px 0 6px
p
    margin-bottom: 8px
.pt-cast
    display: flex
    flex-wrap: wrap
    align-items: center
    gap: 6px
    margin-bottom: 8px
.pt-chip
    padding: 1px 10px
    border-radius: 4px
    background: rgba(var(--v-theme-on-surface), .09)
.pt-label
    font-size: .75rem
    font-weight: 700
    opacity: .65
.pt-staff
    display: grid
    grid-template-columns: 11em 1fr
    gap: 8px
    font-size: .85rem
@media (min-width: 720px)
    .pt.has-side
        grid-template-columns: 3fr 2fr
</style>
