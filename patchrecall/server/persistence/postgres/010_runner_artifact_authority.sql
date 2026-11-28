-- Recheck the paired device in the same transaction as its upload grant and confirmation.
GRANT EXECUTE ON FUNCTION automatecli.authorize_runner_dispatch(uuid,uuid,text,integer) TO automatecli_artifacts;
