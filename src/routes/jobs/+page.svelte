<!--
  - Copyright (C) 2025 jsouthgb
  -
  - This file is part of gdluxx.
  -
  - gdluxx is free software; you can redistribute it and/or modify
  - it under the terms of the GNU General Public License version 2 (GPL-2.0),
  - as published by the Free Software Foundation.
  -->

<script lang="ts">
  import { Icon } from '$lib/components';
  import { JobsList } from '$lib/components/jobs';
  import { PageLayout } from '$lib/components/ui';

  const { data } = $props();
</script>

<PageLayout title="Jobs">
  {#snippet icon()}
    <Icon
      iconName="job"
      size={32}
    />
  {/snippet}
  <JobsList
    initialJobs={data.jobs}
    initialTotal={data.total}
    initialFacets={data.facets}
    initialView={data.view}
    initialFilters={data.filters}
    initialSuccess={data.success}
    initialError={data.error}
    filterOptions={data.filterOptions}
  />
</PageLayout>
