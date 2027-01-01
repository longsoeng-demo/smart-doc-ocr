<?php

namespace App\Policies;

use App\Models\DocumentScan;
use App\Models\User;

class DocumentScanPolicy
{
    public function view(User $user, DocumentScan $documentScan): bool
    {
        return $documentScan->user_id === $user->id;
    }

    public function update(User $user, DocumentScan $documentScan): bool
    {
        return $documentScan->user_id === $user->id;
    }

    public function delete(User $user, DocumentScan $documentScan): bool
    {
        return $documentScan->user_id === $user->id;
    }
}
