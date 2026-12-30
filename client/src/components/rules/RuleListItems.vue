<template>
    <ul class="rule-cards mx-auto" aria-label="録画ルール">
        <li v-for="item in items" :key="item.display.id">
            <article class="rule-card" :class="{ 'rule-card-selected': item.isSelected }" :aria-labelledby="`rule-title-${item.display.id}`">
                <header class="rule-card-heading">
                    <h2 :id="`rule-title-${item.display.id}`">{{ item.display.keyword || 'キーワードなし' }}</h2>
                    <v-chip size="small" variant="tonal" :color="item.display.isEnable ? 'success' : undefined">
                        {{ item.display.isEnable ? '有効' : '停止中' }}
                    </v-chip>
                </header>
                <dl v-if="conditionSummary(item).length > 0" class="rule-card-conditions">
                    <div v-for="condition in conditionSummary(item)" :key="condition.label">
                        <dt>{{ condition.label }}</dt><dd>{{ condition.value }}</dd>
                    </div>
                </dl>
                <div class="rule-card-actions">
                    <v-btn v-if="isEditMode" variant="outlined" :aria-pressed="item.isSelected" @click="selectItem(item)">
                        {{ item.isSelected ? '選択済み' : '選択する' }}
                    </v-btn>
                    <template v-else>
                        <v-switch v-model="item.display.isEnable" hide-details density="compact" color="primary"
                            :aria-label="`${item.display.keyword || 'ルール'}の有効・停止`" @update:model-value="changeState(item)"></v-switch>
                        <v-btn variant="tonal" color="primary" prepend-icon="mdi-pencil-outline"
                            :aria-label="`${item.display.keyword || 'ルール'}を編集`" @click="editRule(item)">編集</v-btn>
                        <RuleItemMenu :ruleItem="item"></RuleItemMenu>
                    </template>
                    <span class="rule-card-count">予約 {{ item.display.reservationsCnt }} 件</span>
                </div>
            </article>
        </li>
    </ul>
</template>

<script lang="ts">
import RuleItemMenu from '@/components/rules/RuleItemMenu.vue';
import { RuleStateData } from '@/model/state/rule/IRuleState';
import { ruleConditionSummary } from '@/util/RuleEditorPresentation';
import Util from '@/util/Util';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

@Component({
    components: {
        RuleItemMenu,
    },
})
class RuleListItems extends Vue {
    @Prop({ required: true })
    public items!: RuleStateData[];

    @Prop({ required: true })
    public isEditMode!: boolean;

    /**
     * ルールの有効、無効を変える
     */
    public conditionSummary(item: RuleStateData) {
        return ruleConditionSummary(item.display);
    }

    public editRule(item: RuleStateData): void {
        Util.move(this.$router, { path: '/search', query: { rule: item.display.id.toString(10) } });
    }

    public changeState(item: RuleStateData): void {
        this.$emit('changeState', item);
    }

    /**
     * item 選択
     */
    public selectItem(item: RuleStateData): void {
        if (this.isEditMode === false) {
            return;
        }

        this.$emit('selected', item.display.id);
    }
}

export default toNative(RuleListItems);
</script>

<style lang="sass" scoped>
.rule-cards
    display: grid
    gap: 12px
    margin: 0
    padding: 0
    max-width: 800px
    list-style: none

.rule-card
    border: 1px solid rgba(var(--v-theme-on-surface), .18)
    border-radius: 14px
    background: rgb(var(--v-theme-surface))
    color: rgb(var(--v-theme-on-surface))
    padding: 12px 14px

.rule-card-selected
    border-color: rgb(var(--v-theme-primary))
    outline: 1px solid rgb(var(--v-theme-primary))

.rule-card-heading
    display: flex
    align-items: baseline
    justify-content: space-between
    gap: 8px

    h2
        font-size: 1rem
        line-height: 1.45
        overflow-wrap: anywhere
        min-width: 0

    .v-chip
        flex-shrink: 0

.rule-card-conditions
    display: grid
    gap: 3px
    margin-top: 7px
    font-size: .875rem

    > div
        display: grid
        grid-template-columns: 5em minmax(0, 1fr)
        gap: 6px

    dt
        color: rgba(var(--v-theme-on-surface), .8)

    dd
        overflow-wrap: anywhere

.rule-card-actions
    margin-top: 6px
    display: flex
    flex-wrap: wrap
    align-items: center
    column-gap: 8px
    row-gap: 3px

    :deep(.v-btn), :deep(.v-selection-control)
        min-height: 44px

    :deep(.v-selection-control__wrapper), :deep(.v-btn--icon)
        min-width: 44px

.rule-card-count
    margin-inline-start: auto
    font-size: .875rem
</style>
